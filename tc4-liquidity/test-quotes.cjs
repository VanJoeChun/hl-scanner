'use strict'
const assert=require('node:assert/strict'),{snapshot,blocked,issue}=require('./quotes.cjs')
async function run(n,mode){
 let t=1000000,used=[[t,840]],calls={},waits=[],pass=0
 const names=Array.from({length:n},(_,i)=>'C'+i)
 function reserve(w){
  assert(w<=1030)
  waits.push(w)
  if(used.reduce((v,r)=>v+r[1],0)+w>1030){t+=61501;used=[]}
 }
 const api={reserve,pool:async(cs,f)=>{for(const c of cs)await f(c)},info:async({type,coin:c},w)=>{
  reserve(w);used.push([t,w]);t+=4
  if(type==='metaAndAssetCtxs'){pass++;return []}
  if(type==='recentTrades'){assert.equal(w,21);return []}
  assert.equal(w,2)
  calls[c]=(calls[c]||0)+1
  if(mode==='fail'&&c==='C0')throw Error()
  return {time:t-(mode==='04'&&+c.slice(1)<10&&!pass?31000:0),levels:[[{px:1}],[{px:2}]]}
 }}
 const r=await snapshot(api,names,()=>({setups:[...names,...(mode==='04'?['ZEC']:[])].map(coin=>({coin}))}),()=>t)
 if(mode==='04'){
  assert.equal(waits[0],572);assert.equal(r.audit[0].why.ZEC,'late')
  assert.equal(Object.keys(r.audit[0].why).length,11);assert.equal(r.audit[1].requests,11)
  assert.equal(calls.C11,1);assert.equal(calls.ZEC,1);assert.equal(calls.C2,2)
 }
 if(mode==='fail'){assert.equal(pass,3);assert.equal(r.why.C0,'book_fetch')}
 else assert.deepEqual(r.why,{})
}
;(async()=>{
 for(const n of [0,13,20,24,43,44,49,60])await run(n,'normal')
 await run(24,'04');await run(20,'fail')
 assert.equal(blocked([],[],['ADA']),false)
 assert.equal(blocked(['ADA'],[],['ADA']),true)
 assert.equal(blocked([],['OTHER'],['ADA']),true)
 assert.equal(issue({trades:[],book:{time:999}},31000),'stale')
 assert.equal(issue({trades:null},31000),'trade_format')
 console.log('PASS quote budgets, 04 replay, targeted retries, failure cap and Pro+ isolation')
})()
