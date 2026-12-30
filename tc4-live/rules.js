// 자동 생성: rules.source.cjs 를 그대로 감쌈. 직접 고치지 않는다.
(function(){const module={exports:{}},require=()=>globalThis.TC4;
'use strict'
const {judge}=require('./core.js')
const sum=a=>a.reduce((s,x)=>s+x,0), avg=a=>sum(a)/a.length
const clip=x=>Math.max(0,Math.min(1,x))
const H=3600000
function ls(a,n){
 const v=a.slice(-n),mid=(n-1)/2
 return avg(v)+mid*sum(v.map((p,i)=>p*(i-mid)))*12/(n*(n*n-1))
}
function width(a){
 const b=a.slice(-14),m=avg(b)
 return Math.sqrt(avg(b.map(x=>(x-m)**2)))/m
}
function valid(a,h){
 return a?.hour===h && a.h.length===96 && a.h.every(([t,u,l,p,v],i)=>t===h+(i-96)*H&&u>=p&&p>=l&&l>0&&v>=0&&[u,l,p,v].every(Number.isFinite))
}
// Closes weighted by hourly volume approximate a profile. No trade-level volume assumed.
function setup(row,c,btc,sign){
 const a=c.h, px=row.px, p=a.map(r=>r[3]), b=btc.h.map(r=>r[3])
 const rel=n=>p.at(-1)/p.at(-1-n)-b.at(-1)/b.at(-1-n)
 const rs=sign*(rel(4)*.4+rel(24)*.6)
 const fast=ls(p,14),slow=ls(p,35),slope=fast-ls(p.slice(0,-2),14)
 const atr=avg(a.slice(-14).map(([t,hi,lo],i)=>Math.max(hi-lo,Math.abs(hi-p[81+i]),Math.abs(lo-p[81+i]))))
 if(!(atr>0)||Math.abs(px-fast)>3*atr||Math.abs(px/p.at(-1)-1)>.07)return null
 const volumes=a.map(r=>r[4]*r[3]),total=sum(volumes)
 if(total<=0)return null
 const wall=sum(volumes.filter((_,i)=>{let gap=sign*(p[i]-px);return gap>=0&&gap<2*atr}))/total
 let align=sign*(fast-slow)>0, expanding=width(p)>width(p.slice(0,-3))
 const parts=[5*(sign===1?row.vote:4-row.vote),20*clip(.5+rs/.08),
  (align?6:0)+6*clip(.5+sign*slope/(2*atr))+3*clip(1-Math.abs(px-fast)/(3*atr)),
  15*clip(1-wall*2),0,0,(expanding?5:0)+5*clip(atr/px/.02)]
 return {coin:row.coin,sign,parts,rs,wall,atr,vote:row.vote,confirmed:row.confirmed}
}
// Nearest stored open interest to one hour ago, 30-90 minutes old. Accepts the former single-value format.
function pastOi(v,now){
 return (Array.isArray(v)?v:v?[v]:[]).filter(x=>x.oi>0&&now-x.at>=30*60000&&now-x.at<=90*60000).sort((a,b)=>Math.abs(now-a.at-H)-Math.abs(now-b.at-H))[0]??null
}
// Rule v3: at least $5,000 resting on both sides within 0.1% of the mid price.
// The former first-five-levels test rejected liquid coins with fine ticks and passed thin coins with coarse ticks.
function deep(book){
 const mid=(+book.levels[0][0]?.px + +book.levels[1][0]?.px)/2
 return book.levels.every(side=>sum(side.filter(l=>Math.abs(l.px/mid-1)<=.001).map(l=>+l.px*l.sz))>=5000)
}
function finish(s,ctx,prev,trades,book,now){
 if(!s||!Array.isArray(trades)||!book?.levels||!Number.isFinite(book.time)||Math.abs(now-book.time)>30000)return null
 const [bid,ask]=book.levels.map(side=>+side[0]?.px)
 const spread=(ask-bid)/bid*10000
 const funding=Number(ctx.funding)
 if(!(bid>0&&ask>=bid&&spread<=10)||ctx.funding==null||!Number.isFinite(funding)||Math.abs(funding)>.0005)return null
 if(!deep(book))return null
 const seen=new Set(),flow=[]
 for(const t of trades){
  if(t.coin!==s.coin||t.time<now-300000||t.time>now||!Number.isFinite(t.time)||!['A','B'].includes(t.side)||!(+t.px*t.sz>0))continue
  const id=t.time+':'+t.tid;if(seen.has(id))continue
  seen.add(id);flow.push(t.px*t.sz*(t.side==='B'?1:-1))
 }
 if(flow.length<10)return null
 const imbalance=sum(flow)/sum(flow.map(Math.abs))
 const past=pastOi(prev,now)
 const oi=past&&ctx.openInterest>0?+ctx.openInterest/past.oi-1:null
 // OI alone does not identify a buyer or seller. Missing history earns no points.
 s.parts[4]=oi===null?0:10*clip(oi/.01)
 s.parts[5]=10*clip(.5+s.sign*imbalance)
 s.parts=s.parts.map(x=>Math.round(x*10)/10)
 const score=Math.round(sum(s.parts)*10)/10
 if(!Number.isFinite(score)||score<70||s.sign*imbalance<=0||s.rs<=0)return null
 return {...s,score,spread,oi,funding,imbalance,count:flow.length}
}
// floor below 50 only widens which quotes are fetched. Selection itself always uses the default.
function prepare(ranked,cache,now,floor=50,rsFloor=0){
 const day=Math.floor(now/86400000)*86400000,h=Math.floor(now/H)*H
 const list=[],lost=[],excluded=[]
 for(const r of ranked){
  const a=cache[r.coin]
  // Known-uncomputable coins (listed today, permanent hole in history) are reported, not treated as an outage.
  if(a?.day===day&&(a.fresh||a.gap)){excluded.push(r.coin);continue}
  if(a?.day!==day||!a.daily?.length){lost.push(r.coin);continue}
  if(a.daily.length>=200)list.push(judge(r,a.daily))
 }
 const baseline=[4,0].map(n=>list.find(x=>x.vote===n)??null)
 const missing=lost.slice(),setups=[]
 for(const r of list){
  if(r.vote===2)continue
  if(!valid(cache[r.coin],h)||!valid(cache.BTC,h)){missing.push(r.coin);continue}
  const s=setup(r,cache[r.coin],cache.BTC,r.vote>=3?1:-1)
  if(s&&s.rs>rsFloor&&sum(s.parts)>=floor)setups.push(s)
 }
 return {baseline,setups,missing,lost,excluded,eligible:list.length}
}
module.exports={deep,pastOi,sum,prepare,finish,ls,valid,setup}

globalThis.TC4Rules=module.exports})()
