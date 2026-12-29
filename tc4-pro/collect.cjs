'use strict'
const api=require('./api.cjs'),T=require('./core.js'),{prepare,finish}=require('./rules.cjs'),{update}=require('./settle.cjs')
const {info,read,save,H,M,D,pool}=api
const state=read('report.json',{version:1,rounds:[]})
const log=()=>{state.updated=Date.now();save('report.json',state)}
async function collect(){
 const key=Math.floor(Date.now()/H)
 if(!state.rounds.some(r=>r.key===key)){
  await api.warm()
  const cache=read('cache.json',{}),prev=read('prior.json',{})
  const initial=T.universe(await info({type:'metaAndAssetCtxs'})).ranked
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
  state.rounds.unshift(r);save('prior.json',prior);log()
 }
 await update(state.rounds.filter(r=>Date.now()-r.entry<72*H),api,Date.now())
 log()
}
collect().catch(e=>{console.error(e.message);process.exitCode=1})
