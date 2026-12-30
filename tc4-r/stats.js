'use strict'
function compareRS(input,step=1,updated=Date.now()){
 const H=3600000,fee=.00075,rows=input.filter(r=>r.rs?.v===1&&r.key%step===0).sort((a,b)=>a.at-b.at)
 const valid=rows.filter(r=>['wait','pass','reject'].includes(r.rs.status))
 function simulate(useRS){
  let next=0,n=0,wins=0,wealth=1,peak=1,dd=0,pending=0,missing=0,filled=0,locked=0
  const trades=[]
  for(const r of valid){
   const p=r.picks.find(x=>x.model==='Pro+')
   if(!p||useRS&&r.rs.coin!==p.coin)continue
   if(r.entry<next){locked++;continue}
   next=r.entry+24*H
   const x=p.returns[24]
   if(!x){if(updated>=next+10000)missing++;else pending++;continue}
   if(!(x.entry>0)||x.hourly?.length!==24||!x.hourly.every(y=>Number.isFinite(y)&&y>0)||x.hourly[23]!==x.close){missing++;continue}
   let end
   for(const price of [x.entry,...x.hourly]){
    const ratio=price/x.entry
    end=wealth*(ratio-fee*(1+ratio))
    peak=Math.max(peak,end);dd=Math.min(dd,end/peak-1)
   }
   trades.push({at:r.entry,coin:p.coin,ret:end/wealth-1})
   wins+=+(end>wealth);n++;wealth=end;filled+=+(x.filled>0)
  }
  return {n,wins,win:n&&!missing?wins/n:null,net:n&&!missing?wealth-1:null,dd:n&&!missing?dd:null,pending,missing,filled,locked,trades}
 }
 return {rows,valid,base:simulate(false),rs:simulate(true)}
}
if(typeof module!=='undefined')module.exports=compareRS
