'use strict'
const models=['TC4','Pro','Liquidity','Pro+Liquidity']
const hh=[1,4,12,24],millis=3600000
function netOf(x,cost,stop=false){
 return (stop?x.stopGross:x.gross)-cost*(1+(stop?x.exitPx:x.close)/x.entry)
}
function mean(a){return a.length?a.reduce((s,x)=>s+x,0)/a.length:null}
function stats(list,h,cost,stop=false){
 const done=list.filter(p=>p.returns[h]&&(!stop||!p.returns[h].invalid))
 const net=done.map(p=>netOf(p.returns[h],cost,stop))
 return {n:net.length,win:mean(net.map(x=>+(x>0))),net:mean(net),mfe:mean(done.map(p=>p.returns[h].mfe)),mae:mean(done.map(p=>p.returns[h].mae))}
}
function join(old,extra){
 const index=new Map(extra.rounds.map(x=>[x.key,x]))
 return old.rounds.flatMap(r=>{
  const v=index.get(r.key)
  if(!v||v.at!==r.at||v.entry!==r.entry)return []
  const picks=[...r.picks,...v.picks].map(p=>({...p,at:r.at,start:r.entry}))
  return [{...r,gaps:v.gaps,count:v.count,picks,complete:!r.missing.length&&!v.gaps.length}]
 })
}
function diagnose(list,h,cost){
 const valid=list.filter(p=>p.returns[h]&&!p.returns[h].invalid)
 const paired=valid.filter(p=>p.after?.returns[h]&&!p.after.returns[h].invalid)
 const rr=valid.map(p=>{const x=p.returns[h];return (Math.abs(p.target/x.entry-1)*100-cost*(1+p.target/x.entry))/(Math.abs(p.stop/x.entry-1)*100+cost*(1+p.stop/x.entry))})
 const rrReal=valid.map(p=>{const x=p.returns[h];return netOf(x,cost,true)/(Math.abs(p.stop/x.entry-1)*100+cost*(1+p.stop/x.entry))})
 const hit=k=>mean(valid.map(p=>+k(p.returns[h])))
 return {n:valid.length,invalid:list.filter(p=>p.returns[h]?.invalid).length,rr:mean(rr),real:mean(rrReal),
  touch:hit(x=>x.hit),target:hit(x=>x.first==='target'),sl:hit(x=>x.stop),saved:hit(x=>x.stop&&netOf(x,cost,true)>netOf(x,cost)),
  rev:hit(x=>!x.stop&&netOf(x,cost)>0),stop:stats(valid,h,cost,true),
  before:stats(paired,h,cost),after:stats(paired.map(p=>p.after),h,cost)}
}
if(typeof module!=='undefined')module.exports={stats,diagnose,join,netOf}
