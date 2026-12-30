'use strict'
// Same 61.5s rolling budget as api.cjs. API reconciles trade cost against response length.
const BOOK=2, TRADES=21, META=20, CAP=1030
function issue(q,now){
 if(!q)return 'late'
 if(q.failure)return q.failure
 if(!Array.isArray(q.trades))return 'trade_format'
 if(!Number.isFinite(q.book?.time)||!q.book.time)return 'book_time'
 if(Math.abs(now-q.book.time)>30000)return 'stale'
 if(!Array.isArray(q.book.levels)||![0,1].every(i=>+q.book.levels[i]?.[0]?.px>0))return 'book_format'
 if(now-q.received>90000)return 'trade_age'
 return null
}
async function snapshot(api,names,analyze,clock=Date.now){
 const quotes=new Map(),audit=[],metrics={},unique=[...new Set(names)]
 let result,why,now,raw
 async function load(coins,kind){
  await api.pool(coins,async coin=>{
   const q=quotes.get(coin),start=clock(),book=kind==='book'
   try{
    q[kind]=await api.info({type:book?'l2Book':'recentTrades',coin},book?BOOK:TRADES)
    if(!book)q.received=clock()
   }catch{q.failure=kind+'_fetch'}
   q[kind+'Ms']=clock()-start
  })
 }
 for(let pass=0;pass<3;pass++){
  // A reservation may itself invalidate old quotes. Recompute before starting.
  const t=clock()
  let todo=pass?result.setups.map(x=>x.coin):unique
  todo=[...new Set(todo)]
  const wanted=pass?todo.filter(c=>issue(quotes.get(c),t)):todo
  const weight=wanted.length*(BOOK+TRADES)+META
  await api.reserve(Math.min(CAP,weight))
  const start=clock()
  if(pass){
   todo=todo.filter(c=>issue(quotes.get(c),start))
   if(todo.length>wanted.length){
    await api.reserve(Math.min(CAP,todo.length*(BOOK+TRADES)+META))
    todo=result.setups.map(s=>s.coin).filter(c=>issue(quotes.get(c),clock()))
   }
  }
  for(const c of todo)quotes.set(c,{})
  // When a burst exceeds the local cap, finish the heavier requests before the book snapshot.
  // Trade samples from earlier chunks must still contain 10 eligible prints within 5 min.
  const large=todo.length*(BOOK+TRADES)+META>CAP
  const chunk=Math.floor((CAP-META)/TRADES)
  for(let i=0;i<todo.length;i+=chunk){
   const batch=todo.slice(i,i+chunk)
   if(large)await api.reserve(batch.length*TRADES)
   await load(batch,'trades')
  }
  await api.reserve(todo.length*BOOK+META)
  await load(todo,'book')
  raw=await api.info({type:'metaAndAssetCtxs'},META);now=clock()
  result=analyze(raw,now)
  why={}
  for(const {coin} of result.setups){
   const q=quotes.get(coin)
   // Large batches are not exempt from freshness checks.
   const err=issue(q,now)
   if(err)why[coin]=err
   metrics[coin]={bookMs:q?.bookMs,tradeMs:q?.tradesMs,bookAgeMs:q?.book?.time?now-q.book.time:null,tradeAgeMs:q?.received?now-q.received:null}
  }
  audit.push({waitMs:start-t,elapsedMs:now-start,requests:todo.length,why,failed:Object.fromEntries(Object.keys(why).map(c=>[c,metrics[c]]))})
  if(!Object.keys(why).length)break
 }
 return {quotes,raw,now,result,why,audit,metrics}
}
const blocked=(inputMissing,lost,big)=>lost.length>0||inputMissing.some(c=>big.includes(c))
module.exports={snapshot,issue,blocked}
