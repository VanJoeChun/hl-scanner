// 접속한 순간의 TC4 Pro 롱·숏 1순위. 공개 시세 읽기만 한다. 채점은 rules.js(수집기와 같은 규칙)가 한다.
(function(root,f){const a=f();if(typeof module==='object'&&module.exports)module.exports=a;else root.TC4Live=a})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict'
const M=60000,H=60*M,D=24*H,LIMIT=1180
const BIG=new Set(['BTC','ETH','SOL','XRP','DOGE','BNB','ADA','LINK','AVAX','LTC'])
const cost=b=>b.type==='candleSnapshot'?20+Math.floor((b.req.endTime-b.req.startTime)/({'1h':H,'4h':4*H,'1d':D}[b.req.interval]*60)):b.type==='recentTrades'?21:b.type==='l2Book'?2:20
// 분당 한도(IP 기준 1,200) 안에서만 요청한다. 새로고침해도 쓴 양을 기억한다.
function client({fetcher,now,sleep,used=[],save=()=>{},wait=()=>{}}){
 return async function info(body){
  const w=cost(body)
  for(let k=0;;k++){
   for(;;){
    while(used.length&&now()-used[0][0]>61000)used.shift()
    if(used.reduce((s,x)=>s+x[1],0)+w<=LIMIT)break
    wait(Math.max(1,Math.ceil((61000-(now()-used[0][0]))/1000)));await sleep(500)
   }
   used.push([now(),w]);save(used)
   try{
    const r=await fetcher('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',credentials:'omit'})
    if(!r.ok)throw Error('HTTP '+r.status)
    return await r.json()
   }catch(e){const busy=/429/.test(e.message);if(k>=(busy?4:2))throw e;await sleep(busy?15000:1500*(k+1))}
  }
 }
}
async function pool(items,n,fn){let i=0;await Promise.all(Array.from({length:Math.min(n,items.length)},async()=>{while(i<items.length)await fn(items[i++])}))}
// 두 저장본 중 종목마다 더 최근 것을 쓴다
function merge(a,b){const out={...a};for(const k in b||{}){const x=out[k],y=b[k];if(!x||(y.hour||0)>(x.hour||0)||(y.hour||0)===(x.hour||0)&&y.day>x.day)out[k]=y}return out}
async function load(coin,c,io,T,row){
 const now=io.now(),day=Math.floor(now/D)*D,hour=Math.floor(now/H)*H
 let a=c[coin]
 const age=a?.day?(day-a.day)/D:99
 // 일봉 200개가 안 되는 종목은 후보가 아니므로 시간봉을 받지 않는다. 날짜가 바뀌면 200개를 채웠는지 다시 본다.
 const young=a?.day===day&&a.daily.length<200
 if(young)return
 if(!a?.daily?.length||age>3||a.daily.length<200||a.gap){
  if(a?.day!==day){
   const rows=await io.info({type:'candleSnapshot',req:{coin,interval:'1d',startTime:day-500*D,endTime:now}})
   if(!rows.length)throw Error('일봉 없음')
   const done=rows.filter(r=>r.t<day)
   a=c[coin]={...a,day,fresh:!done.length,daily:T.closes(done,day-D)}
   a.gap=a.daily.length<200&&done.some(r=>r.t<=day-200*D)
  }
  if(a.daily.length<200)return
 }
 // 투표 2/4는 롱도 숏도 될 수 없으므로 시간봉이 필요 없다. 가격이 움직여 달라지면 아래 scan이 다시 받는다.
 if(a.day===day&&a.hour!==hour&&row&&coin!=='BTC'&&T.judge(row,a.daily).vote===2)return
 if(a.hour!==hour||a.day!==day){
  const old=(a.h||[]).filter(r=>r[0]>=hour-96*H&&r[0]<hour),from=old.length&&a.hour>hour-96*H?a.hour:hour-96*H
  const rows=from<hour?await io.info({type:'candleSnapshot',req:{coin,interval:'1h',startTime:from,endTime:hour-1}}):[]
  const m=new Map(old.map(r=>[r[0],r]))
  for(const r of rows)if(r.t<hour)m.set(r.t,[r.t,+r.h,+r.l,+r.c,+r.v])
  const h=[...m.values()].sort((x,y)=>x[0]-y[0])
  let daily=a.daily
  if(a.day!==day){
   // 일봉 종가는 그날 마지막 시간봉 종가와 같다. 하나라도 없으면 일봉을 직접 받는다.
   const add=[];for(let d=a.day;d<day;d+=D)add.push(m.get(d+23*H)?.[3])
   daily=add.every(x=>x>0)?daily.concat(add).slice(-500):T.closes((await io.info({type:'candleSnapshot',req:{coin,interval:'1d',startTime:day-500*D,endTime:now}})).filter(r=>r.t<day),day-D)
  }
  c[coin]={day,daily,hour,h:h.slice(-96),gap:false,fresh:false}
 }
}
const sum=a=>a.reduce((x,y)=>x+y,0)
// 통과하지 못한 까닭 하나 (규칙과 같은 순서)
function thin(R,ctx,book){
 const [bid,ask]=book.levels.map(x=>+x[0]?.px)
 if(!(bid>0&&ask>=bid&&(ask-bid)/bid*1e4<=10))return '매수·매도 호가 차이가 큼'
 if(!(Math.abs(Number(ctx.funding))<=.0005))return '펀딩비가 과도함'
 if(!R.deep(book))return '호가 물량이 적음'
 return ''
}
function why(R,s,ctx,trades,book,now){
 const t=thin(R,ctx,book);if(t)return t
 const f=trades.filter(t=>t.time>=now-300000&&t.time<=now)
 if(f.length<10)return '최근 체결이 적음'
 if(s.sign*sum(f.map(t=>t.px*t.sz*(t.side==='B'?1:-1)))<=0)return s.sign===1?'최근 체결이 매도 우위':'최근 체결이 매수 우위'
 return '점수가 70점에 못 미침'
}
async function scan({io,T,R,P,cache,prior}){
 for(let round=0;;round++){
  const hour=Math.floor(io.now()/H)
  let raw=await io.info({type:'metaAndAssetCtxs'}),at=io.now(),list=T.universe(raw).ranked
  if(!list.length)throw Error('거래대금 조건에 맞는 종목이 없습니다')
  const failed=new Set()
  for(let k=0;k<3;k++){
   const names=k?[...new Set([...R.prepare(list,cache,io.now()).missing,...failed])].filter(n=>n==='BTC'||list.some(r=>r.coin===n)):[...new Set(['BTC',...list.map(r=>r.coin)])];let done=0
   if(k&&!names.length)break
   await pool(names,6,async n=>{try{await load(n,cache,io,T,list.find(r=>r.coin===n));failed.delete(n)}catch{failed.add(n)}io.progress(++done,names.length)})
   // 자료를 받는 데 8초 넘게 걸렸을 때만 가격을 새로 받는다
   if(io.now()-at>8000){raw=await io.info({type:'metaAndAssetCtxs'});at=io.now();list=T.universe(raw).ranked}
  }
  const now=io.now()
  if(Math.floor(now/H)!==hour&&round<2)continue
  const ctx=new Map(raw[0].universe.map((r,i)=>[r.name,raw[1][i]]))
  const p=R.prepare(list,cache,now),lost=new Set([...p.missing,...failed].filter(c=>c==='BTC'||list.some(r=>r.coin===c)))
  if(!p.eligible)throw Error('시세를 받지 못했습니다')
  const px=new Map(list.map(r=>[r.coin,r])),side={}
  const dress=(s,extra)=>s&&{coin:s.coin,sign:s.sign,score:s.score,parts:s.parts,rs:s.rs*s.sign,vote:s.vote,imbalance:s.imbalance,oi:s.oi??null,why:s.why,px:px.get(s.coin).px,usd:px.get(s.coin).usd,big:BIG.has(s.coin),...extra}
  // 미결제약정 점수는 이미 알 수 있으므로, 남은 불확실성은 체결 흐름 10점뿐이다.
  const oiPart=c=>Math.max(...[0,30000,60000].map(d=>{const x=R.pastOi(prior[c],now+d),o=+ctx.get(c).openInterest;return x&&o>0?10*Math.max(0,Math.min(1,(o/x.oi-1)/.01)):0}))
  const queue=sign=>p.setups.filter(s=>s.sign===sign).map(s=>({...s,parts:s.parts.slice(),base:sum(s.parts),top:sum(s.parts)+oiPart(s.coin)+10})).sort((a,b)=>b.top-a.top)
  io.partial?.({v:1,pending:true,at:now,eligible:p.eligible,lost:[],...Object.fromEntries([[1,'long'],[-1,'short']].map(([g,k])=>{const s=queue(g)[0];return [k,{pick:null,near:dress(s&&{...s,score:Math.round((s.top-10)*10)/10,why:'최근 체결 확인 중'})??null}]}))})
  for(const sign of [1,-1]){
   const cand=queue(sign)
   let best=null,near=null
   for(const s of cand){
    // 최고로 잘 나와도 통과하거나 앞설 수 없는 종목은 조회하지 않아도 결과가 같다(.4는 반올림 여유).
    if(s.top+.4<70||best&&s.top+.4<best.score)break
    try{
     const book=await io.info({type:'l2Book',coin:s.coin}),bad=thin(R,ctx.get(s.coin),book)
     // 호가에서 이미 탈락이면 체결은 조회하지 않아도 결과가 같다
     if(bad){const x=Math.round((s.top-10)*10)/10;if(!near||x>near.score)near={...s,score:x,why:bad};continue}
     const trades=await io.info({type:'recentTrades',coin:s.coin}),t=Math.max(io.now(),book.time)
     const v=R.finish(s,ctx.get(s.coin),prior[s.coin],trades,book,t)
     const total=Math.round(sum(s.parts)*10)/10
     // 동점이면 거래대금이 큰 쪽
     if(v){if(!best||v.score>best.score||v.score===best.score&&px.get(v.coin).usd>px.get(best.coin).usd)best=v}
     else if(!near||total>near.score)near={...s,score:total,why:why(R,s,ctx.get(s.coin),trades,book,t)}
    }catch{lost.add(s.coin)}
   }
   if(!best&&!near){
    // 1차 기준에도 못 든 종목 중 가장 가까운 것
    const w=R.prepare(list,cache,now,0,-1).setups.filter(s=>s.sign===sign).sort((a,b)=>sum(b.parts)-sum(a.parts))[0]
    if(w)near={...w,score:Math.round(sum(w.parts)*10)/10,why:w.rs<=0?(sign===1?'비트코인보다 약함':'비트코인보다 강함'):'점수가 낮음'}
   }
   side[sign]={pick:dress(best),near:best?null:dress(near)}
  }
  for(const r of list){
   const v=[prior[r.coin]??[]].flat().filter(x=>now-x.at<2*H).sort((a,b)=>b.at-a.at)
   if(!v.length||now-v[0].at>=10*M)v.unshift({oi:+ctx.get(r.coin).openInterest,at:now})
   prior[r.coin]=v.slice(0,12)
  }
  return {v:1,at:now,long:side[1],short:side[-1],eligible:p.eligible,total:list.length,lost:[...lost],excluded:p.excluded,bigs:P?P.candidates(p.setups).map(s=>({...s,px:px.get(s.coin).px})):[]}
 }
}
// Pro+ : 대형 10종 롱 후보를 점수순으로 보며 세 조건을 모두 채운 첫 코인을 찾는다. 4시간봉이 바뀌기 전에는 다시 받지 않는다.
async function confirm({io,P,bigs,store}){
 const list=[],lost=[];let pick=null
 for(const s of bigs){
  const slot=Math.floor(io.now()/P.F)*P.F
  let x=store[s.coin]
  try{if(x?.slot!==slot){x=P.levels(P.rows(await io.info(P.request(s.coin,io.now()))),io.now());if(!x)throw Error('4시간봉 부족');store[s.coin]=x}}catch{lost.push(s.coin);continue}
  const marks=P.marks(x,s.px),r={...s,marks,n:marks.filter(Boolean).length,r4:x.r4,vah:x.vah,close:x.close,adx:x.adx,plus:x.plus,minus:x.minus}
  list.push(r)
  if(r.n===3){pick=r;break}
 }
 return {pick,near:pick?null:list.slice().sort((a,b)=>b.n-a.n||b.base-a.base)[0]??null,checked:list.length,lost}
}
return {client,scan,confirm,load,merge,cost,BIG,M,H,D,LIMIT}
})
