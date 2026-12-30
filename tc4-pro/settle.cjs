'use strict'
const M=60000,H=M*60, periods=[1,4,12,24]
function settle(rows,base,h,sign){
 const first=rows.get(base)
 if(!(first?.o>0))return null
 const entry=+first.o
 let high=entry,low=entry,close
 for(let t=base;t<base+h*H;t+=M){
  const r=rows.get(t)
  if(!r||!(+r.h>=+r.c&&+r.c>=+r.l&&+r.h>=+r.o&&+r.o>=+r.l&&r.l>0&&Number.isFinite(+r.h)))return null
  high=Math.max(high,+r.h);low=Math.min(low,+r.l);close=+r.c
 }
 const a=100*(high/entry-1),b=100*(low/entry-1)
 return {entry,close,gross:sign*100*(close/entry-1),mfe:sign===1?a:-b,mae:sign===1?b:-a}
}
// A few absent minutes (exchange history holes) are held flat at the previous close and counted.
// Limits: 5 in a row, 1% of the horizon rounded up (1, 3, 8, 15), never the entry minute, only 10 minutes after the window closed.
function bridge(rows,base,h,now){
 const end=base+h*H
 if(!rows.has(base)||now<end+10*M)return 0
 const add=[]
 let run=0,last=rows.get(base)
 for(let t=base+M;t<end;t+=M){
  const r=rows.get(t)
  if(r){if(!r.filled)last=r;run=r.filled?run+1:0;continue}
  if(++run>5)return 0
  add.push({t,s:last.s,o:last.c,h:last.c,l:last.c,c:last.c,filled:true})
 }
 if(add.length>Math.ceil(h*.6))return 0
 for(const r of add)rows.set(r.t,r)
 return add.length
}
function holes(rows,base,h){let n=0;for(let t=base;t<base+h*H;t+=M)if(rows.get(t)?.filled)n++;return n}
async function update(rounds,api,now,trackPath=false){
 const need=new Map()
 for(const r of rounds)for(const p of r.picks){
  const due=periods.filter(h=>!p.returns[h]&&now>=r.entry+h*H+5000)
  if(!due.length)continue
  if(!need.has(p.coin))need.set(p.coin,[])
  need.get(p.coin).push([r,p,due])
 }
 await api.pool([...need.keys()],async c=>{
  const tasks=need.get(c),first=Math.min(...tasks.map(([r])=>r.entry)),last=Math.max(...tasks.map(([r,,hs])=>r.entry+Math.max(...hs)*H))
  const rows=new Map()
  for(let start=first;start<last;start+=1800*M){
   const end=Math.min(last,start+1800*M)
   const candles=await api.bars(c,'1m',start,end-1)
   for(const b of candles)if(b.s===c&&b.t>=start&&b.t<end&&b.t+M<=now)rows.set(b.t,b)
  }
  for(const [r,p,hs] of tasks)for(const h of hs){
   bridge(rows,r.entry,h,now)
   const result=settle(rows,r.entry,h,p.sign),n=result?holes(rows,r.entry,h):0
   if(result&&trackPath&&r.rs&&p.model==='Pro+'&&h===24){
    result.hourly=Array.from({length:24},(_,i)=>+rows.get(r.entry+(i+1)*H-M).c)
   }
   if(result&&n<=Math.ceil(h*.6))p.returns[h]=n?{...result,filled:n}:result
  }
 })
}
module.exports={periods,settle,update,bridge,holes}
