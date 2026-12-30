'use strict'
const {BIG,F}=require('../tc4-live/plus.js')
const H=3600000,mean=a=>a.reduce((s,x)=>s+x,0)/a.length
function series(a,slot){
 const m=new Map((a||[]).map(x=>[x[0],x[3]]))
 const prices=Array.from({length:23},(_,i)=>m.get(slot-(22-i)*F-H))
 return prices.every(x=>Number.isFinite(x)&&x>0)?prices:null
}
async function prepareRS(cache,at,api){
 const slot=Math.floor(at/F)*F,prices={}
 for(const c of BIG)prices[c]=series(cache[c]?.h,slot)
 // A top-volume cutoff can exclude a peer from the hourly cache. Never shrink the ranking universe.
 await api.pool(BIG.filter(c=>!prices[c]),async coin=>{
  const bars=await api.bars(coin,'1h',slot-23*F,slot-1)
  prices[coin]=series(bars.filter(r=>r.s===coin&&r.T<slot).map(r=>[r.t,0,0,+r.c]),slot)
 })
 return {slot,prices}
}
function rotation({slot,prices},candidate,blocked){
 const missing=BIG.filter(c=>!prices[c])
 if(missing.length||blocked)return {v:1,slot,missing,status:'incomplete'}
 const rows=BIG.map(coin=>{
  const ratio=prices[coin].map((x,i)=>x/prices.BTC[i])
  const z=ratio.map((v,i)=>v/mean(ratio.slice(Math.max(0,i-9),i+1)))
  return {coin,current:z.at(-1),previous:z.at(-5),average:mean(z.slice(-10))}
 })
 for(const x of rows){
  x.from=1+rows.filter(y=>y.previous>x.previous).length
  x.rank=1+rows.filter(y=>y.current>x.current).length
  x.pass=x.rank<x.from&&x.current>1&&x.current>x.average
 }
 const pick=rows.find(x=>x.coin===candidate?.coin)
 return {v:1,slot,missing,rows,status:!candidate?'wait':pick?.pass?'pass':'reject',coin:pick?.pass?pick.coin:null}
}
module.exports={prepareRS,rotation,series}
