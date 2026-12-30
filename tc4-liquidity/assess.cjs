'use strict'
const {settle,periods,bridge,holes}=require('../tc4-pro/settle.cjs')
const H=3600000,M=60000
function paths(map,start,h,p){
 const r=settle(map,start,h,p.sign)
 if(!r)return null
 const s=p.sign
 if(s*(r.entry-p.stop)<=0||s*(p.target-r.entry)<=0)return {...r,invalid:true}
 let hit=false,stop=false,exit=null,first=null,exitPx=r.close
 for(let t=start;t<start+h*H;t+=M){
  const x=map.get(t),sl=s===1?+x.l<=p.stop:+x.h>=p.stop,tp=s===1?+x.h>=p.target:+x.l<=p.target
  if(sl&&!stop){stop=true;exit=t;exitPx=s===1?Math.min(+x.o,p.stop):Math.max(+x.o,p.stop)}
  if(tp)hit=true
  if(!first&&(sl||tp))first=sl?'stop':'target'
 }
 return {...r,hit,stop,first,exit,exitPx,stopGross:s*100*(exitPx/r.entry-1)}
}
function bos(map,r,p){
 if(!p.threshold||p.bosAt)return null
 // Only completed UTC 5m candles starting on or after original entry.
 let next=Math.ceil(r.entry/(5*M))*5*M
 for(let t=r.entry;t<r.entry+H;t+=M){
  const x=map.get(t)
  if(!x||!Number.isFinite(+x.c))return null
  if(p.sign===1?(x.l<=p.stop||x.h>=p.target):(x.h>=p.stop||x.l<=p.target))return null
  if(t+M>=next+5*M&&(t+M)%(5*M)===0&&p.sign*(x.c-p.threshold)>0)return t+2*M
 }
 return null
}
async function updateExtra(rounds,api,now){
 const byCoin=new Map()
 for(const r of rounds){
  if(now<r.entry+H+5000||now>r.entry+72*H)continue
  for(const p of r.picks){
   if(periods.every(h=>p.returns[h]&&(!p.after||p.after.returns[h])))continue
   if(!byCoin.has(p.coin))byCoin.set(p.coin,[])
   byCoin.get(p.coin).push([r,p])
  }
 }
 await api.pool([...byCoin.keys()],async coin=>{
  const list=byCoin.get(coin),map=new Map(),end=Math.floor((now-5000)/M)*M
  for(const [r,p] of list){
   const limit=Math.min(end,r.entry+26*H)
   if(!map.has(r.entry)||!map.has(limit-M)){
    const rows=await api.bars(coin,'1m',r.entry,limit-1)
    for(const x of rows)if(x.s===coin&&x.t+M<=limit)map.set(x.t,x)
   }
   bridge(map,r.entry,1,now)
   const start=bos(map,r,p)
   if(start&&start<=end)p.after??={entry:start,returns:{}}
   for(const h of periods){
    for(const [t,obj] of [[r.entry,p],[p.after?.entry,p.after]]){
     if(!obj||obj.returns[h]||t+h*H>end)continue
     bridge(map,t,h,now)
     const result=paths(map,t,h,p),n=result?holes(map,t,h):0
     if(result&&n<=Math.ceil(h*.6))obj.returns[h]=n?{...result,filled:n}:result
    }
   }
  }
 })
}
module.exports={paths,bos,updateExtra}
