'use strict'
const {M,info,pool}=require('../tc4-pro/api.cjs')
const step=5*M
async function getFive(names,at){
 const end=Math.floor(at/step)*step
 const map=new Map()
 await pool(names,async coin=>{
   const rows=await info({type:'candleSnapshot',req:{coin,interval:'5m',startTime:end-450*step,endTime:end-1}},29)
   const valid=rows.filter(x=>x.s===coin&&x.t<end&&x.T<end)
   map.set(coin,valid.map(x=>[x.t,+x.o,+x.h,+x.l,+x.c]))
 })
 return map
}
module.exports=getFive
if(require.main===module){
 const api=require('../tc4-pro/api.cjs'),T=require('../tc4-pro/core.js')
 ;(async()=>{
 const names=T.universe(await api.info({type:'metaAndAssetCtxs'})).ranked.map(x=>x.coin)
 const d=await getFive(names,Date.now())
 api.save('replay.json',Object.fromEntries(d));console.log(d.size)
 })()
}
