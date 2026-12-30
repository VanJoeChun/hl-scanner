'use strict'
const $=x=>document.getElementById(x), H=3600000, hours=[1,4,12,24]
const esc=v=>String(v).replace(/[&<>"']/g,x=>'&#'+x.charCodeAt(0)+';')
const num=(x,d=2)=>Number.isFinite(x)?x.toFixed(d):'—'
const pct=x=>Number.isFinite(x)?'<span class="'+(x>0?'up':x<0?'dn':'')+'">'+(x>0?'+':'')+num(x)+'%</span>':'—'
const date=t=>new Date(t).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const dir=s=>s===1?'<b class="up">롱</b>':'<b class="dn">숏</b>'
const tbl=(title,rows)=>'<div class="panel"><table><thead><tr>'+title.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(a=>'<tr>'+a.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const info=(p)=>p.vote+'/4표 · '+(p.vote===p.confirmed?'전일과 동일':'전일 '+p.confirmed+'/4표')
const scoreNames=['TC4 투표','BTC 상대강도','LSMA 추세','매물대 추정','OI 증가','체결 불균형','변동성'],caps=[20,20,15,15,10,10,10]
function parts(p){
 if(!p?.parts)return ''
 return '<details><summary>점수 근거 7개</summary><p>스프레드 '+num(p.spread,1)+'bp · 펀딩 '+num(100*p.funding,4)+'%<br>OI '+(p.oi===null?'기준 없음':pct(p.oi*100))+' · 순매수 비율 '+pct(p.imbalance*100)+' ('+p.count+'건)</p>'+p.parts.map((v,i)=>'<div class="flex"><span>'+scoreNames[i]+'</span><span>'+v+' / '+caps[i]+'</span></div><div class="bar"><i style="width:'+(+v/caps[i]*100)+'%"></i></div>').join('')+'</details>'
}
function card(r,s){
 const get=k=>r.picks.find(p=>p.sign===s&&p.model===k),pro=get('Pro'),base=get('TC4')
 return '<article><div class="flex">'+dir(s)+'<span class="badge">TC4 Pro · 1순위</span></div><div class="flex"><strong>'+esc(pro?.coin??(r.missing.length?'판정 보류':'관망'))+'</strong>'+(pro?'<b>'+num(pro.score,1)+' / 100</b>':'')+'</div><div class="note">'+(pro?info(pro):r.missing.length?'조회 누락 '+esc(r.missing.join(', ')):'조건을 모두 충족한 종목 없음')+'</div>'+parts(pro)+'<div class="ref flex"><span>기존 TC4</span><b>'+esc(base?.coin??(r.lost.length?'판정 보류':'관망'))+'</b></div><div class="note">'+(base?info(base):r.lost.length?'일봉 누락':'해당 방향 후보 없음')+'</div></article>'
}
let rounds=[],period=4,limit=10,rows=[],fee,slip,paired
const cost=id=>Math.min(5,Math.max(0,+$(id).value||0))
function state(p,h){
 if(p.returns[h])return pct(evaluate(p.returns[h],fee,slip).net)
 if(Date.now()<p.start+h*H)return '진행 중'
 return reportAt>=p.start+h*H+5000?'자료 누락':'집계 대기'
}
let reportAt=0,cycleLimit=12
function render(){
 fee=cost('fee');slip=cost('slip');paired=$('paired').checked
 const all=observations(rounds,+$('side').value,+$('days').value,paired,Date.now())
 const models=['TC4','Pro']
 $('costlabel').textContent='편도 수수료 '+fee+'% + 체결비용 '+slip+'% · 계산 기준'
 const rate=s=>s.n?num(s.rate,1)+'%':'—'
 let matrix=[]
 for(const h of hours){
  const pair=models.map(m=>summary(completed(all.filter(x=>x.model===m),h,fee,slip,paired)))
  matrix.push([h+'시간',...pair.flatMap(s=>[s.n,rate(s),pct(s.net)])])
 }
 $('compare').innerHTML=tbl(['보유','TC4 건','승률','평균 순익','Pro 건','승률','평균 순익'],matrix)+'<div class="note">평가 완료 건 기준 · 승률은 비용 차감 후 집계 · 펀딩 제외<br>— 는 평가 표본 없음 · 30건 미만은 소표본</div>'
 $('horizon').innerHTML=hours.map(h=>'<button data-h="'+h+'" class="'+(h===period?'on':'')+'">'+h+'시간</button>').join('')
 const done=completed(all,period,fee,slip,paired)
 const stats=(label,f)=>{const s=summary(done.filter(x=>f(x.p)));return [label,s.wins===undefined?'0건':s.wins+'/'+s.n,rate(s),pct(s.net),pct(s.mfe),pct(s.mae)]}
 $('bands').innerHTML=tbl(['방식·점수','승/전체','승률','순익','유리','불리'],[stats('TC4',p=>p.model==='TC4'),stats('Pro 전체',p=>p.model==='Pro'),...[70,80,90].map(a=>stats(a===90?'90~100':a+'점대',p=>p.score>=a&&(a===90||p.score<a+10)))])+'<div class="note">유리·불리 = 보유 중 최대 유리·불리 변동률의 평균</div>'
 const cycles=rounds.filter(r=>!+$('days').value||r.at>=Date.now()-$('days').value*24*H)
 $('cycles').innerHTML=tbl(['최근 시점','TC4 롱','숏','Pro 롱','숏'],cycles.slice(0,cycleLimit).map(r=>[date(r.at),...models.flatMap(m=>[1,-1].map(s=>{
  const p=r.picks.find(x=>(x.model===m||x.model===m+'(이전)')&&x.sign===s)
  return p?esc(p.coin):(m==='TC4'?r.lost:r.missing).length?'누락':'관망'
 }))]))+'<div class="note">기간에 포함된 전체 회차 · 예약이 지연되거나 건너뛰면 기록 시각이 달라집니다.</div>'
 $('older').hidden=cycles.length<=cycleLimit
 rows=all.filter(p=>(!$('model').value||p.model===$('model').value)&&p.coin.toUpperCase().includes($('search').value.trim().toUpperCase()))
 $('history').innerHTML=rows.slice(0,limit).map(p=>'<details><summary><div class="flex"><span>'+dir(p.sign)+'　'+esc(p.coin)+' · '+p.model+(p.score?' '+p.score+'점':'')+'</span><span>'+date(p.at)+'</span></div><div class="sub">'+hours.map(h=>h+'h '+state(p,h)).join('　')+'</div></summary><p>가상 진입 '+date(p.start)+' · '+info(p)+'</p>'+tbl(['기간','진입가','종료가','순익','유리','불리'],hours.map(h=>{let r=p.returns[h];return [h+'h',r?.entry??'—',r?.close??'—',state(p,h),pct(r?.mfe),pct(r?.mae)]}))+parts(p)+'</details>').join('')||'<div class="empty">조건에 맞는 추천 기록이 없습니다.</div>'
 $('more').hidden=rows.length<=limit;$('csv').disabled=!rows.length
}
$('csv').onclick=()=>{
 const data=[['추천UTC','진입UTC','방식','방향','종목','점수','시간','진입가','종료가','가격수익률%','비용%','순수익률%','최대유리%','최대불리%','편도수수료%','편도체결비용%']]
 for(const p of rows)for(const h of hours){
  const x=p.returns[h]?evaluate(p.returns[h],fee,slip):{}
  data.push([new Date(p.at).toISOString(),new Date(p.start).toISOString(),p.model,p.sign===1?'long':'short',p.coin,p.score,h,x.entry,x.close,x.gross,x.cost,x.net,x.mfe,x.mae,fee,slip])
 }
 const csv=data.map(line=>line.map(x=>'"'+(typeof x==='string'&&/^[=+@\s-]/.test(x)?"'":'')+String(x??'').replaceAll('"','""')+'"').join(',')).join('\r\n')
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download='tc4-comparison.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}
$('older').onclick=()=>{cycleLimit+=24;render()}
$('more').onclick=()=>{limit+=15;render()}
$('horizon').onclick=e=>{if(e.target.dataset.h){period=+e.target.dataset.h;render()}}
for(const id of ['fee','slip','days','paired','side','model','search'])$(id).oninput=()=>{limit=10;render()}
async function refresh(){
 if($('refresh').disabled)return
 $('refresh').disabled=true
 try{
  const r=await fetch('https://raw.githubusercontent.com/VanJoeChun/hl-scanner/tc4-pro-data-v1/report.json?t='+Math.floor(Date.now()/60000),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(16000)})
  if(!r.ok)throw Error()
  const data=await r.json(),latest=data.rounds[0]
  if(!latest||data.version!==1)throw Error()
  // Pro picks made before rule v3 (order book depth) stay visible but never mix into the statistics.
  rounds=data.rounds.map(r=>r.v>=3?r:{...r,picks:r.picks.map(p=>p.model==='Pro'?{...p,model:'Pro(이전)'}:p)});reportAt=data.updated
  const stale=Date.now()-latest.at>2*H
  $('status').innerHTML=(stale?'<b class="warn">지연된 기록 · </b>':'')+date(latest.at)+' 관찰 · '+latest.eligible+'/'+latest.total+'종목 · '+rounds.length+'회 누적'
  $('current').innerHTML='<div class="grid">'+[1,-1].map(s=>card(latest,s)).join('')+'</div><div class="note">장중 잠정 투표 · 가상 진입 '+date(latest.entry)+' · 매시간 기록 갱신</div>'
  render();$('view').hidden=false
 }catch{$('status').textContent=rounds.length?'갱신 실패 · 이전 기록 '+date(rounds[0].at):'기록을 가져오지 못했습니다. 잠시 후 다시 갱신하세요.'}
 finally{$('refresh').disabled=false}
}
$('refresh').onclick=refresh
refresh()
setInterval(()=>{if(!document.hidden)refresh()},300000)
