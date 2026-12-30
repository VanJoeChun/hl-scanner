'use strict'
;(()=>{
const $=id=>document.getElementById(id),L=TC4Live,{M,H}=L,DATA='https://raw.githubusercontent.com/VanJoeChun/hl-scanner/tc4-pro-data-v1/'
const esc=v=>String(v).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const box={get(k,d){try{return JSON.parse(localStorage.getItem('tc4live-'+k))??d}catch{return d}},set(k,v){try{localStorage.setItem('tc4live-'+k,JSON.stringify(v))}catch{}}}
const clock=t=>new Date(t).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'numeric',minute:'2-digit'})
const ago=t=>{const m=Math.floor((Date.now()-t)/M);return m<1?'방금':m<60?m+'분 전':m<1440?Math.floor(m/60)+'시간 전':Math.floor(m/1440)+'일 전'}
const pct=(x,n=2)=>(x>0?'+':'')+x.toFixed(n)+'%'
let last=null,busy=false,rounds=[]
function card(side,sign,pending){
 const p=side.pick,s=p||side.near,name=sign===1?'롱':'숏',cls=sign===1?'':'s '
 if(!s)return `<article class="${cls}off"><div class="row"><span class="side">${name}</span><span class="tag">관망</span></div><div class="coin">후보 없음</div></article>`
 const size=s.big?'<span class="tag">대형 코인</span>':'<span class="tag w">대형 외 · 참고만</span>'
 const rows=[['일봉 추세',sign===1?'상승 '+s.vote+'/4':'하락 '+(4-s.vote)+'/4'],['비트코인 대비',pct(s.rs*100)]]
 if(s.imbalance!=null)rows.push(['방금 체결 10건',(s.imbalance>0?'매수':'매도')+' 우위 '+Math.round(Math.abs(s.imbalance)*100)+'%'])
 if(!p)rows.push(['부족한 점',s.why])
 return `<article class="${cls}${p?'':'off'}"><div class="row"><span class="side">${name} ${p?'1순위':pending?'· 확인 중':'· 관망'}</span>${size}</div>
<div class="coin">${p?'':'<span class="px">가장 가까운 후보 </span>'}${esc(s.coin)}</div><div class="row"><span class="px">$${TC4.price(s.px)}</span><span class="px">${s.score} / 100 (통과 70)</span></div>
<div class="bar"><i style="width:${Math.max(0,Math.min(100,s.score))}%"></i></div><dl>${rows.map(r=>`<div><dt>${r[0]}</dt><dd>${esc(r[1])}</dd></div>`).join('')}</dl></article>`
}
// 과거 시험에서 근거가 가장 뚜렷했던 신호: 대형 10종 롱 + 확인 조건 3개
function plusCard(r){
 const q=r.plus,head=t=>`<div class="row"><span class="side">확인된 롱 ${t}</span><span class="tag">대형 10종 전용</span></div>`
 if(!q)return `<article class="off wide">${head('· 확인 중')}</article>`
 const s=q.pick||q.near,bad=q.lost.length?`<p class="note warn">확인하지 못한 코인: ${esc(q.lost.join(', '))}</p>`:''
 if(!s)return `<article class="off wide">${head('· 관망')}<p class="note">${q.lost.length?'':'대형 10종 가운데 롱 1차 점수를 통과한 코인이 없습니다.'}</p>${bad}</article>`
 const m=[['가격이 지난주 R4 위',s.marks[0],'$'+TC4.price(s.r4)],['4시간 종가가 VAH 위',s.marks[1],'$'+TC4.price(s.vah)],['상승 추세가 강함 (ADX 20 초과)',s.marks[2],s.plus>s.minus?'ADX '+s.adx.toFixed(0):'하락 방향']]
 return `<article class="${q.pick?'':'off '}wide">${head(q.pick?'1순위':'· 관망')}
<div class="coin">${q.pick?'':'<span class="px">가장 가까운 후보 </span>'}${esc(s.coin)}</div><div class="row"><span class="px">$${TC4.price(s.px)}</span><span class="px">조건 ${s.n}/3 충족</span></div>
<dl class="chk">${m.map(x=>`<div><dt>${x[0]} <span class="px">${esc(x[2])}</span></dt><dd class="${x[1]?'up':'dim'}">${x[1]?'✓ 충족':'미충족'}</dd></div>`).join('')}</dl>${bad}
<p class="note">24시간 보유 기준. 과거(2023~26) 평균 +1.1%, 승률 52%, 나쁜 5%는 하루 -7% 안팎. 앞으로도 맞는지는 기록 중입니다.</p></article>`
}
function show(r,old){
 $('plus').className=old?'old':'';$('plus').innerHTML=plusCard(r)
 $('cards').className='grid'+(old?' old':'')
 $('cards').innerHTML=card(r.long,1,r.pending)+card(r.short,-1,r.pending)
 const n=[]
 if(r.pending)n.push('순위를 확정하는 중입니다. 아직 추천이 아닙니다.')
 else if(!r.long.pick&&!r.short.pick)n.push('지금은 통과한 코인이 없습니다. 회색 카드는 추천이 아니라 가장 가까운 후보입니다.')
 if(r.lost?.length)n.push('<span class="warn">시세를 받지 못한 종목이 있어 순위가 달라질 수 있습니다: '+esc(r.lost.slice(0,6).join(', '))+'</span>')
 if(!r.pending)n.push('체결·호가 조건은 몇 초 만에도 바뀝니다. 한 번 더 계산해도 같은 코인이 나오는지 확인하세요.')
 n.push('과거 시험에서 근거가 있던 것은 대형 코인 롱뿐이고, 숏은 비용을 빼면 손실이었습니다.')
 $('foot').innerHTML=n.join('<br>')
}
const label=()=>{if(last&&!busy)$('status').textContent=ago(last.at)+' 계산 · '+clock(last.at)+' · '+last.eligible+'개 코인 비교'}
async function json(name){const r=await fetch(DATA+name+'.json?t='+Math.floor(Date.now()/M),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error(name);return r.json()}
async function run(){
 if(busy)return
 busy=true;$('go').disabled=true;$('bar').style.width='3%'
 const say=t=>{$('status').textContent=(last?'이전 결과('+ago(last.at)+') 표시 중 · ':'')+t}
 say('시세를 불러오는 중…');if(last)show(last,true)
 try{
  const [c,q]=await Promise.all(['cache','prior'].map(n=>json(n).catch(()=>({}))))
  const cache=L.merge(box.get('cache',{}),c),mine=box.get('prior',{}),prior={...mine}
  for(const k in q)prior[k]=[...[q[k]].flat(),...[mine[k]??[]].flat()]
  let step=''
  const io={now:Date.now,partial:r=>{if(!last)show(r,true)},progress:(i,n)=>{step=i+'/'+n+'개 확인';say(step);$('bar').style.width=Math.max(3,95*i/n)+'%'},
   info:L.client({fetcher:(u,o)=>fetch(u,{...o,signal:AbortSignal.timeout(15000)}),now:Date.now,sleep:n=>new Promise(r=>setTimeout(r,n)),used:box.get('used',[]),save:v=>box.set('used',v),wait:s=>say('조회 한도 때문에 잠시 대기 '+s+'초'+(step?' · '+step:''))})}
  const r=await L.scan({io,T:TC4,R:TC4Rules,P:TC4Plus,cache,prior})
  show(r,false)
  const store=box.get('levels',{});r.plus=await L.confirm({io,P:TC4Plus,bigs:r.bigs,store});box.set('levels',store)
  box.set('cache',cache);box.set('prior',prior);box.set('last',r)
  last=r;$('bar').style.width='100%';show(r,false);busy=false;label()
 }catch(e){
  busy=false;$('bar').style.width='0'
  $('status').textContent=(/[가-힣]/.test(e.message)?e.message:'시세 서버에서 응답을 받지 못했습니다')+(last?' · 이전 결과('+ago(last.at)+')를 표시합니다.':' · 잠시 뒤 다시 계산해 주세요.')
 }finally{$('go').disabled=false;setTimeout(()=>{if(!busy)$('bar').style.width='0'},900)}
}
async function past(){
 try{
  rounds=(await json('report')).rounds
  const list=rounds.flatMap(r=>r.picks.filter(p=>p.model==='Pro').map(p=>({...p,at:r.at,entry:r.entry,old:!(r.v>=3)})))
  if(!list.length){$('past').textContent='아직 기록된 Pro 추천이 없습니다.';return}
  const net=x=>x.gross-.075*(1+x.close/x.entry),cell=(p,h)=>{const x=p.returns[h];return x?`<span class="${net(x)>0?'up':'dn'}">${pct(net(x))}</span>`:Date.now()<p.entry+h*H?'대기':'—'}
  $('past').className='panel'
  $('past').innerHTML='<table><thead><tr><th>추천</th><th>1시간</th><th>4시간</th><th>12시간</th><th>24시간</th></tr></thead><tbody>'+list.slice(0,10).map(p=>`<tr><td><b class="${p.sign===1?'up':'dn'}">${p.sign===1?'롱':'숏'}</b> ${esc(p.coin)}<br><span class="px" style="font-size:12px">${clock(p.at)}${p.old?' · 이전 기준':''}</span></td>${[1,4,12,24].map(h=>'<td>'+cell(p,h)+'</td>').join('')}</tr>`).join('')+'</tbody></table>'
  $('past').insertAdjacentHTML('afterend','<p class="note">자동 수집 기록 '+list.length+'건 · 왕복 비용 0.15% 차감 · 이 화면에서 계산한 결과는 기록에 넣지 않습니다.</p>')
 }catch{$('past').textContent='기록을 불러오지 못했습니다.'}
}
// 확인된 롱의 자동 기록과, 조건 없이 고른 대형 롱 1순위(비교용)의 24시간 평균
async function pastPlus(){
 try{
  const ledger=await json('plus'),latest=ledger.rounds[0]
  if(latest?.rs&&$('rs-home')){
   const status={wait:'관망',reject:'순위 조건 미충족',incomplete:'자료 누락',pass:'롱 · '+latest.rs.coin}
   $('rs-home').textContent='정기 관찰 '+clock(latest.at)+' · '+(status[latest.rs.status]||'집계 중')
  }
  const all=ledger.rounds.flatMap(r=>r.picks.map(p=>({...p,at:r.at,entry:r.entry}))),net=p=>p.returns[24]?p.returns[24].gross-.075*(1+p.returns[24].close/p.returns[24].entry):null
  const stat=m=>{const v=all.filter(p=>p.model===m).map(net).filter(x=>x!==null);return v.length?v.length+'건 평균 '+pct(v.reduce((a,b)=>a+b,0)/v.length)+' · 승률 '+Math.round(100*v.filter(x=>x>0).length/v.length)+'%':'아직 24시간이 지난 기록 없음'}
  const mine=all.filter(p=>p.model==='Pro+').slice(0,5)
  $('past2').innerHTML='확인된 롱: '+stat('Pro+')+'<br>비교용(조건 없는 대형 롱 1순위): '+stat('Big')+(mine.length?'<br>최근: '+mine.map(p=>esc(p.coin)+' '+clock(p.at)+(net(p)===null?'':' '+pct(net(p)))).join(' · '):'')+'<br>매시간 기록이라 서로 겹치는 기간이 많습니다. 100건도 실제로는 며칠치일 수 있습니다.'
 }catch{$('past2').textContent='확인된 롱 기록은 다음 자동 수집부터 쌓입니다.'}
}
last=box.get('last',null);if(last?.v!==1)last=null
if(last)show(last,true);else $('cards').innerHTML=''
$('go').onclick=run
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy&&(!last||Date.now()-last.at>5*M))run()})
setInterval(label,30000)
run();past();pastPlus()
})()
