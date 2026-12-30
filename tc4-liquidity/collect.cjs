'use strict'
const api=require('../tc4-pro/api.cjs'),T=require('../tc4-pro/core.js'),{prepare,finish}=require('../tc4-pro/rules.cjs'),{update}=require('../tc4-pro/settle.cjs')
const {info,read,save,H,M,D,pool}=api
const getFive=require('./candles.cjs'),{select}=require('./signal.cjs'),{updateExtra}=require('./assess.cjs')
const extra=read('liquidity.json',{version:1,rounds:[]})
const state=read('report.json',{version:1,rounds:[]})
const log=()=>{state.updated=Date.now();save('report.json',state)}
async function collect(){
 const key=Math.floor(Date.now()/H)
 if(!state.rounds.some(r=>r.key===key)){
  await api.warm()
  const cache=read('cache.json',{}),prev=read('prior.json',{})
  const initial=T.universe(await info({type:'metaAndAssetCtxs'})).ranked
  const five=await getFive(initial.map(r=>r.coin),Date.now())
  if(key!==Math.floor(Date.now()/H))throw Error('hour boundary during warmup: retry')
  const shortlist=prepare(initial,cache,Date.now()).setups
  // Fetch short-lived quotes last. A scan taking too long must not join stale features.
  const live={}
  if(shortlist.length<=20)await api.reserve(50*shortlist.length+20)
  await pool(shortlist.map(s=>s.coin),async coin=>{
   const book=await info({type:'l2Book',coin})
   const trades=await info({type:'recentTrades',coin},30)
   live[coin]={book,trades}
  })
  const raw=await info({type:'metaAndAssetCtxs'}),now=Date.now()
  const ranked=T.universe(raw).ranked
  if(!ranked.length)throw Error('empty market')
  const ctx=new Map(raw[0].universe.map((r,i)=>[r.name,raw[1][i]]))
  const prior=Object.fromEntries(ranked.map(r=>[r.coin,{oi:+ctx.get(r.coin).openInterest,at:now}]))
  const {baseline,setups,lost,missing,eligible}=prepare(ranked,cache,now)
  const choices=[]
  for(const s of setups){
   const l=live[s.coin]
   if(!l||Math.abs(now-l.book?.time)>30000||!l.book?.time||!Array.isArray(l.trades)){missing.push(s.coin);continue}
   const v=finish(s,ctx.get(s.coin),prev[s.coin],l.trades,l.book,now)
   if(v)choices.push(v)
  }
  const picks=[]
  for(const [i,sign] of [1,-1].entries()){
   const base=baseline[i]
   if(base&&!lost.length)picks.push({model:'TC4',sign,coin:base.coin,vote:base.vote,confirmed:base.confirmed,returns:{}})
   const pro=choices.filter(s=>s.sign===sign).sort((a,b)=>b.score-a.score)[0]
   if(pro&&!missing.length)picks.push({...pro,model:'Pro',returns:{}})
  }
  const r={key:Math.floor(now/H),at:now,entry:(Math.floor(now/M)+2)*M,total:ranked.length,eligible,lost,missing,checked:setups.length,picks}
  if(!eligible||state.rounds.some(x=>x.key===r.key))throw Error('invalid cycle')
  console.log('cycle',r.key,eligible,missing,shortlist.length,picks.map(p=>[p.model,p.sign,p.coin,p.score]))
  try{
   const sweep=select(ranked,cache,five,now,choices,missing.length>0)
   extra.rounds.unshift({key:r.key,at:now,entry:r.entry,...sweep})
   console.log('liquidity',sweep.count,'missing',sweep.gaps.length,sweep.picks.map(x=>[x.model,x.coin]))
  }catch(e){console.error('Liquidity unavailable',e.message)}
  state.rounds.unshift(r);save('prior.json',prior);log()
 }
 await update(state.rounds.filter(r=>Date.now()-r.entry<72*H),api,Date.now())
 await updateExtra(extra.rounds,api,Date.now())
 log()
 extra.updated=state.updated
 save('liquidity.json',extra)
}
collect().catch(e=>{console.error(e.message);process.exitCode=1})
