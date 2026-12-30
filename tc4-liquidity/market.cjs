'use strict'
// Average coin over the same clock: every snapshot already holds all prices, so this costs no request.
// ret[h] = mean simple return (%) of the ranked coins from this snapshot to the one h hours later (within 20 minutes).
const H=3600000,hs=[1,4,12,24]
function step(market,key,now,ranked){
 const px=Object.fromEntries(ranked.map(x=>[x.coin,x.px]))
 for(const r of market.rounds){
  if(!r.px)continue
  for(const h of hs){
   if(r.ret[h]||Math.abs(now-r.at-h*H)>20*60000)continue
   const a=Object.keys(r.px).filter(c=>px[c]>0&&r.px[c]>0).map(c=>(px[c]/r.px[c]-1)*100)
   if(a.length)r.ret[h]={mean:Math.round(a.reduce((s,x)=>s+x,0)/a.length*1e4)/1e4,n:a.length,at:now}
  }
  if(now-r.at>25*H)delete r.px
 }
 if(!market.rounds.some(r=>r.key===key))market.rounds.unshift({key,at:now,px,ret:{}})
 return market
}
module.exports={step}
