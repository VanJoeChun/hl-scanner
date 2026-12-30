'use strict'
const $=id=>document.getElementById(id)
const html=v=>String(v).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const date=x=>new Date(x).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const num=(x,n=2)=>Number.isFinite(x)?x.toFixed(n):'—'
const price=x=>x>0?String(+x.toPrecision(7)):'—'
const rate=x=>x==null?'—':num(100*x,1)+'%'
const color=x=>x==null?'—':'<span class="'+(x>0?'up':x<0?'dn':'muted')+'">'+(x>0?'+':'')+num(x)+'%</span>'
const fmt=m=>m==='Pro'?'TC4 Pro':m==='Liquidity'?'TC4 Liquidity':m==='Pro+Liquidity'?'TC4 Pro + Liquidity':'TC4'
const direction=s=>s===1?'<b class="up">롱</b>':'<b class="dn">숏</b>'
const table=(cols,rows)=>'<div class="panel"><table><thead><tr>'+cols.map(c=>'<th>'+c+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
let rounds=[],h=4,cost=.075,limit=12,records=[],updated=0
const keep=new Set()
try{for(const m of JSON.parse(localStorage.getItem('tc4-keep')||'[]'))if(models.includes(m))keep.add(m)}catch{}
function detail(p){
 if(!p.target)return p.vote+'/4표 · 전일 '+p.confirmed+'/4표'+(p.score?' · '+p.score+'점':'')
 return '스윕 '+date(p.time)+' · 회복선 '+price(p.level)+'<br>손절 '+price(p.stop)+' · 반대편 '+price(p.target)+'<br>5분 BOS '+price(p.threshold)+' · '+(p.bosAt?'추천 전 확인':p.after?'확인 후 진입 '+date(p.after.entry):p.threshold?'추천 시 미확인':'기준 없음')+'<br>스윕 '+p.quality+'점'+(p.combined!=null?' · Pro '+p.pro+'점 · 결합 '+p.combined+'점':'')
}
function card(m,r){
 const picks=r.picks.filter(p=>p.model===m),saved=keep.has(m)
 const gap=m==='TC4'?r.lost.length:m==='Pro'?r.missing.length:r.gaps.length+(m==='Pro+Liquidity'?r.missing.length:0)
 return '<div class="method '+(saved?'saved':'')+'"><div class="flex"><h3>'+fmt(m)+'</h3><button data-keep="'+m+'" aria-pressed="'+saved+'">'+(saved?'★ 킵 해제':'☆ 킵')+'</button></div><div class="legs">'+[1,-1].map(s=>{
  const p=picks.find(x=>x.sign===s)
  const score=m==='Liquidity'?p?.quality:m==='Pro+Liquidity'?p?.combined:p?.score
  return '<div class="leg">'+direction(s)+'<strong>'+html(p?.coin??(gap?'보류':'관망'))+'</strong><div class="sub">'+(p?(score!=null?score+'점':p.vote+'/4표'):(gap?'데이터 누락':'조건 미충족'))+'</div></div>'
 }).join('')+'</div>'+(picks.length?'<details><summary>선정 근거</summary>'+picks.map(p=>'<p>'+direction(p.sign)+' '+html(p.coin)+' · '+detail(p)+'</p>').join('')+'</details>':'')+'</div>'
}
function showCards(){
 const r=rounds[0]
 $('cards').innerHTML=models.map(m=>card(m,r)).join('')
}
$('cards').onclick=e=>{
 const m=e.target.dataset.keep;if(!models.includes(m))return
 if(keep.has(m))keep.delete(m);else keep.add(m)
 try{localStorage.setItem('tc4-keep',JSON.stringify([...keep]))}catch{$('state').textContent='브라우저 저장 차단 · 킵은 이 화면에서만 유지됩니다.'}
 showCards()
}
function result(p,n){
 return p.returns[n]?color(netOf(p.returns[n],cost)):Date.now()<p.start+n*millis?'진행 중':updated<p.start+n*millis+5000?'집계 대기':'자료 누락'
}
const value=id=>Math.min(5,Math.max(0,+$(id).value||0))
function render(){
 cost=value('fee')+value('slip')
 $('cost').textContent='비용 가정 · 편도 '+num(cost,3)+'% 및 산출 기준'
 $('tabs').innerHTML=hh.map(n=>'<button aria-pressed="'+(n===h)+'" class="'+(n===h?'on':'')+'" data-h="'+n+'">'+n+'시간</button>').join('')
 const days=+$('days').value,side=+$('side').value,paired=$('matched').checked
 const sample=rounds.filter(r=>!days||r.at>=Date.now()-86400000*days)
 const full=sample.filter(r=>r.complete)
 const set=full.flatMap(r=>[1,-1].flatMap(s=>{
  const a=r.picks.filter(p=>p.sign===s)
  return side&&side!==s||paired&&(a.length!==4||a.some(p=>!p.returns[h]))?[]:a
 }))
 const by=m=>set.filter(p=>p.model===m)
 const line=(k,x)=>[k,x.n?x.n+'건':'0',rate(x.win),color(x.net),color(x.mfe),color(x.mae)]
 const sums=models.map(m=>line(m,stats(by(m),h,cost)))
 $('stats').innerHTML=table(['방식','완료','승률','평균 순익','유리','불리'],sums)+'<div class="section-note">공통 '+full.length+'회 · 조회 누락 '+(sample.length-full.length)+'회 제외 · '+h+'시간 기준<br>— 미평가 · 30건 미만은 소표본 · 펀딩 제외</div>'
 const ds=models.slice(2).map(m=>[m,diagnose(by(m),h,cost)])
 $('diagnosis').innerHTML=table(['방식','평가','반전 성공','반대편 도달','목표 우선'],ds.map(([m,d])=>[m,d.n,rate(d.rev),rate(d.touch),rate(d.target)]))+
 table(['방식','손절 발생','손절 유효','계획 R','실현 R'],ds.map(([m,d])=>[m,rate(d.sl),rate(d.sl?d.saved/d.sl:null),num(d.rr),num(d.real)]))+
 table(['방식','손절 적용 승률','손절 적용 순익','진입 이탈'],ds.map(([m,d])=>[m,rate(d.stop.win),color(d.stop.net),d.invalid+'건']))+
 '<div class="section-note">롱·숏 1순위만 평가합니다. 진입 이탈은 시작 가격이 이미 손절·목표 범위를 벗어난 사례입니다.</div>'
 $('bos').innerHTML=table(['방식','쌍','전 승률','후 승률','전 순익','후 순익'],ds.map(([m,d])=>[m,d.before.n,rate(d.before.win),rate(d.after.win),color(d.before.net),color(d.after.net)]))
 records=(paired?set:sample.flatMap(r=>r.picks)).filter(p=>(!side||p.sign===side)&&(!$('model').value||p.model===$('model').value)&&p.coin.toUpperCase().includes($('query').value.trim().toUpperCase()))
 $('recent').innerHTML=records.slice(0,limit).map(p=>{
  const x=p.returns[h]
  return '<details><summary>'+direction(p.sign)+' '+html(p.coin)+' · '+p.model+' · '+date(p.at)+'<div class="sub">'+hh.map(n=>n+'h '+result(p,n)).join('　')+'</div></summary><p>'+detail(p)+'<br>가상 진입 '+date(p.start)+'</p>'+
  table(['기간','진입','종료','순익','유리','불리'],hh.map(n=>{let a=p.returns[n];return [n+'h',price(a?.entry),price(a?.close),result(p,n),color(a?.mfe),color(a?.mae)]}))+
  (x&&p.target?'<p>'+h+'시간 · '+(x.invalid?'진입 이탈':(x.first==='target'?'목표 우선':x.first==='stop'?'손절 우선':'양쪽 미도달')+' · 손절 적용 '+color(netOf(x,cost,true)))+'</p>':'')+'</details>'
 }).join('')||'<p>해당 추천이 없습니다.</p>'
 $('next').hidden=records.length<=limit;$('export').disabled=!records.length
}
$('next').onclick=()=>{limit+=12;render()}
$('tabs').onclick=e=>{if(e.target.dataset.h){h=+e.target.dataset.h;render()}}
for(const key of ['side','days','matched','model','query','fee','slip'])$(key).oninput=()=>{limit=12;render()}
$('export').onclick=()=>{
 const lines=[['UTC','model','side','coin','hours','fee_pct','slip_pct','entry','close','net_pct','MFE','MAE','stop','target','stop_net_pct','target_hit','first','bos_entry_utc','bos_net_pct','sweep_score','pro_score']]
 for(const p of records)for(const n of hh){
  const x=p.returns[n],y=p.after?.returns[n]
  lines.push([new Date(p.at).toISOString(),p.model,p.sign===1?'Long':'Short',p.coin,n,value('fee'),value('slip'),x?.entry,x?.close,x?netOf(x,cost):'',x?.mfe,x?.mae,p.stop,p.target,x?.exitPx?netOf(x,cost,true):'',x?.hit,x?.first,p.after?new Date(p.after.entry).toISOString():'',y?netOf(y,cost):'',p.quality,p.pro??p.score])
 }
 const csv=lines.map(a=>a.map(x=>'"'+(typeof x==='string'&&/^[=+@\s-]/.test(x)?"'":'')+String(x??'').replaceAll('"','""')+'"').join(',')).join('\r\n')
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download='tc4-four.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
async function refresh(){
 if($('refresh').disabled)return
 $('refresh').disabled=true
 try{
  const [old,v]=await Promise.all(['report','liquidity'].map(async name=>{
   const res=await fetch('https://raw.githubusercontent.com/VanJoeChun/hl-scanner/tc4-pro-data-v1/'+name+'.json?t='+Math.floor(Date.now()/60000),{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(18000)})
   if(!res.ok)throw Error();return res.json()
  }))
  const joined=join(old,v)
  if(!joined.length)throw Error()
  rounds=joined;updated=Math.min(old.updated,v.updated)
  const r=rounds[0]
  $('state').innerHTML=(Date.now()-r.at>2*millis?'<span class="warn">지연된 기록 · </span>':'')+date(r.at)+' 관찰 · '+r.eligible+'종목 · 스윕 후보 '+r.count+'개<br>공통 '+rounds.length+'회 · 가상 진입 '+date(r.entry)+(r.complete?'':'<br><span class="warn">시세 일부 누락 · 잠정 순위, 성과 비교 제외</span>')
  showCards();render();$('main').hidden=false
 }catch{$('state').textContent=rounds.length?'갱신 실패 · 이전 기록 '+date(rounds[0].at):'공통 기록 대기 중이거나 조회에 실패했습니다. 잠시 후 갱신하세요.'}
 finally{$('refresh').disabled=false}
}
$('refresh').onclick=refresh;refresh();setInterval(()=>{if(!document.hidden)refresh()},300000)
