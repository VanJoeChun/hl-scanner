'use strict'
function evaluate(result,fee,slip){
 const cost=(fee+slip)*(1+result.close/result.entry)
 return {...result,cost,net:result.gross-cost}
}
function summary(results){
 const n=results.length
 if(!n)return {n}
 const avg=k=>results.reduce((a,r)=>a+r[k],0)/n
 const wins=results.filter(r=>r.net>0).length
 return {n,wins,rate:100*wins/n,net:avg('net'),gross:avg('gross'),mfe:avg('mfe'),mae:avg('mae')}
}
function observations(rounds,sign,days,paired,now){
 const rows=[]
 for(const r of rounds){
  if(days&&r.at<now-days*86400000)continue
  for(const side of [1,-1]){
   if(sign&&side!==sign)continue
   const picks=r.picks.filter(p=>p.sign===side)
   if(paired&&picks.length!==2)continue
   for(const p of picks)rows.push({...p,at:r.at,start:r.entry,peer:picks.find(x=>x.model!==p.model)})
  }
 }
 return rows
}
function completed(rows,h,fee,slip,paired){
 return rows.filter(p=>p.returns[h]&&(!paired||p.peer?.returns[h])).map(p=>({...evaluate(p.returns[h],fee,slip),p}))
}
if(typeof module!=='undefined')module.exports={evaluate,summary,observations,completed}
