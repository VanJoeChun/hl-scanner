'use strict'
const fs=require('node:fs'),path=require('node:path'),T=require('./core.js')
const H=3600000,M=60000,D=H*24
const sleep=n=>new Promise(r=>setTimeout(r,n))
const dir=process.env.TC4_DATA||'../../data'
fs.mkdirSync(dir,{recursive:true})
function read(name,empty){let p=path.join(dir,name);return fs.existsSync(p)?JSON.parse(fs.readFileSync(p,'utf8')):empty}
function save(name,obj){let p=path.join(dir,name);fs.writeFileSync(p+'.tmp',JSON.stringify(obj));fs.renameSync(p+'.tmp',p)}
const used=[]
async function reserve(weight){
 if(weight>1030)throw Error('batch beyond minute budget')
 while(true){
  while(used.length && Date.now()-used[0][0]>61500)used.shift()
  if(used.reduce((a,u)=>a+u[1],0)+weight<=1030)return
  await sleep(600)
 }
}
async function info(body,weight=20){
 if(body.type==='l2Book')weight=2
 if(body.type==='recentTrades')weight=21
 if(!['candleSnapshot','metaAndAssetCtxs','recentTrades','l2Book','fundingHistory'].includes(body.type))throw Error('public data only')
 for(let i=0;;i++){
  while(true){
   while(used.length && Date.now()-used[0][0]>61500)used.shift()
   if(used.reduce((a,u)=>a+u[1],0)+weight<=1030)break
   await sleep(600)
  }
  const bill=[Date.now(),weight];used.push(bill)
  try{
   const r=await fetch('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
   if(!r.ok)throw Error('HTTP '+r.status)
   const result=await r.json()
   if(body.type==='recentTrades'&&Array.isArray(result))bill[1]=20+Math.ceil(result.length/20)
   return result
  }catch(e){if(i>=2)throw e;await sleep(3500*(i+1))}
 }
}
async function pool(items,fn){
 let next=0
 await Promise.all(Array.from({length:Math.min(5,items.length)},async()=>{
  while(next<items.length){let item=items[next++];try{await fn(item)}catch(e){console.warn('skip',String(item).slice(0,18),e.message)}}
 }))
}
const bars=(coin,interval,startTime,endTime)=>info({type:'candleSnapshot',req:{coin,interval,startTime,endTime}},21+Math.ceil((endTime-startTime)/({ '1m':M,'1h':H,'1d':D }[interval]*60)))
async function warm(){
 const now=Date.now(),day=Math.floor(now/D)*D,hour=Math.floor(now/H)*H
 const resp=await info({type:'metaAndAssetCtxs'}), {ranked}=T.universe(resp)
 const names=[...new Set(['BTC',...ranked.map(r=>r.coin)])]
 const cache=read('cache.json',{})
 await pool(names,async c=>{
  let a=cache[c]??={}
  if(a.day!==day||!a.daily?.length){
   const got=await bars(c,'1d',day-500*D,now)
   if(!got.length)throw Error('daily')
   // Only today's unfinished candle means a listing without history, not a failed request.
   const rows=got.filter(x=>x.t<day)
   a.fresh=!rows.length
   a.daily=T.closes(rows,day-D);a.day=day
   a.gap=a.daily.length<200 && rows.some(x=>x.t<=day-200*D)
  }
 })
 save('cache.json',cache)
 await pool(names.filter(c=>cache[c].daily?.length>=200),async c=>{
  let a=cache[c];if(a.hour===hour)return
  let b=await bars(c,'1h',hour-96*H,hour-1)
  a.h=b.filter(r=>r.t<hour).map(r=>[r.t,+r.h,+r.l,+r.c,+r.v])
  a.hour=hour
 })
 save('cache.json',cache)
 console.log('history',names.length,names.filter(c=>cache[c].hour===hour).length)
}
module.exports={reserve,info,warm,read,save,pool,bars,H,M,D}
if(require.main===module)warm()
