'use strict'
const $=k=>document.getElementById(k),esc=x=>String(x).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const time=t=>new Date(t).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
const pct=v=>v==null?'—':(100*v).toFixed(2)+'%'
const paint=v=>v==null?'—':'<span class="'+(v<0?'down':'up')+'">'+(v>0?'+':'')+pct(v)+'</span>'
const table=(head,rows)=>'<table><thead><tr>'+head.map(v=>'<th>'+v+'</th>').join('')+'</tr></thead><tbody>'+rows.map(a=>'<tr>'+a.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
const label={wait:'관망',reject:'필터 제외',incomplete:'집계 보류',pass:'통과'}
const base=r=>r.picks.find(p=>p.model==='Pro+')
let ledger
function render(){
 const all=compareRS(ledger.rounds,1,ledger.updated),r=all.rows.at(-1)
 if(!r){$('status').textContent='배포 후 첫 정기 관찰을 기다리고 있습니다.';$('data').hidden=true;return}
 const {rows,valid,base:a,rs:b}=compareRS(ledger.rounds,+$('step').value,ledger.updated)
 const s=r.rs,p=base(r)
 $('status').textContent=(Date.now()-r.at>7200000?'기록 지연 · ':'')+time(r.at)+' 정기 관찰 · 롱 전용'
 const card=(title,x)=>'<article><small>'+title+'</small><b>'+esc(x)+'</b></article>'
 $('cards').innerHTML=card('TC4 Pro+',p?.coin??(r.blocked||r.lost.length?'집계 보류':'관망'))+card('TC4 Pro+ R',s.coin||label[s.status])
 $('why').textContent=({wait:'Pro+ 진입 조건을 충족한 종목이 없습니다.',pass:'Pro+ 1순위가 상대강도 조건도 통과했습니다.',reject:'Pro+ 1순위가 상대강도 조건을 충족하지 못했습니다.',incomplete:'자료 누락으로 비교에서 제외했습니다. '+(s.missing||[]).join(', ')})[s.status]
 const pair=(title,f)=>[title,f(a),f(b)]
 $('stats').innerHTML=table(['모의 비교','Pro+','Pro+ R'],[pair('완료 거래',x=>x.n+'건'),pair('승률',x=>pct(x.win)),pair('누적 순수익률',x=>paint(x.net)),pair('최대낙폭',x=>pct(x.dd)),pair('보유·정산 대기',x=>x.pending+'건'),pair('정산 누락',x=>x.missing+'건'),pair('보간 포함',x=>x.filled+'건')])
 const gaps=rows.length?(rows.at(-1).key-rows[0].key)/+$('step').value+1-rows.length:0
 $('coverage').textContent=(rows.length?time(rows[0].at)+'부터 · ':'')+'공통 '+valid.length+'회 · 자료 부족 '+(rows.length-valid.length)+'회 · 중간 누락 '+gaps+'회. '+(Math.min(a.n,b.n)<30?'완료 표본이 작아 우열 판단을 보류합니다.':'')+' — 미평가'
 $('ranking').innerHTML=s.rows?table(['종목','이전 → 현재','상대강도','R 조건'],[...s.rows].sort((a,b)=>a.rank-b.rank).map(x=>[esc(x.coin),x.from+' → '+x.rank,x.current.toFixed(4),x.pass?'<strong>통과</strong>':'—'])):'<p>순위 자료가 부족합니다.</p>'
 $('recent').innerHTML=table(['관찰 시각','Pro+','Pro+ R'],all.rows.slice(-24).reverse().map(x=>[time(x.at),esc(base(x)?.coin??(x.blocked||x.lost.length?'보류':'관망')),esc(x.rs.coin||label[x.rs.status])]))
 $('data').hidden=false
}
async function refresh(){
 if($('reload').disabled)return
 $('reload').disabled=true
 try{
  const res=await fetch('https://raw.githubusercontent.com/VanJoeChun/hl-scanner/tc4-pro-data-v1/plus.json?t='+Math.floor(Date.now()/60000),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(18000)})
  if(!res.ok)throw Error()
  ledger=await res.json();render()
 }catch{$('status').textContent='조회 실패 · 이전 표시가 남아 있을 수 있습니다. 새로고침해 주세요.'}
 finally{$('reload').disabled=false}
}
$('step').onchange=()=>{if(ledger)render()}
$('reload').onclick=refresh;refresh();setInterval(()=>{if(!document.hidden)refresh()},300000)
