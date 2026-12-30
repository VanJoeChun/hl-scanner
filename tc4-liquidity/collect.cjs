'use strict'
const api=require('../tc4-pro/api.cjs'),T=require('../tc4-pro/core.js'),{prepare,finish,sum}=require('../tc4-pro/rules.cjs'),{update}=require('../tc4-pro/settle.cjs')
const {info,read,save,H,M,D,pool}=api
const getFive=require('./candles.cjs'),{select}=require('./signal.cjs'),{updateExtra}=require('./assess.cjs'),{step}=require('./market.cjs')
const P=require('../tc4-live/plus.js'),plus=read('plus.json',{version:1,rounds:[]})
const extra=read('liquidity.json',{version:1,rounds:[]})
const state=read('report.json',{version:1,rounds:[]})
const log=()=>{state.updated=Date.now();save('report.json',state)}
const {prepareRS,rotation}=require('../tc4-r/rotation.cjs')
const {snapshot,blocked}=require('./quotes.cjs')
async function collect(){
 const key=Math.floor(Date.now()/H)
 if(!state.rounds.some(r=>r.key===key)){
  await api.warm()
  const cache=read('cache.json',{}),prev=read('prior.json',{})
  const rotationInput=await prepareRS(cache,Date.now(),api).catch(()=>null)
  const initial=T.universe(await info({type:'metaAndAssetCtxs'})).ranked
  const five=await getFive(initial.map(r=>r.coin),Date.now())
  if(key!==Math.floor(Date.now()/H))throw Error('hour boundary during warmup: retry')
  // Prices move during the scan. Coins just under the entry line also get quotes, up to the one-minute budget of 20.
  const wide=prepare(initial,cache,Date.now(),42,-.004).setups,core=s=>s.rs>0&&sum(s.parts)>=50
  const near=wide.filter(s=>!core(s)).sort((a,b)=>sum(b.parts)-sum(a.parts))
  const strong=wide.filter(core),shortlist=[...strong,...near.slice(0,Math.max(0,20-strong.length))]
  const {quotes,raw,now,result,why,audit,metrics}=await snapshot(api,shortlist.map(s=>s.coin),(raw,at)=>{
   const ranked=T.universe(raw).ranked
   if(!ranked.length)throw Error('empty market')
   if(Math.floor(at/H)!==key)throw Error('hour boundary during quote refresh: retry')
   return {...prepare(ranked,cache,at),ranked}
  })
  const {baseline,setups,lost,missing,excluded,eligible,ranked}=result
  const plusBlocked=blocked(missing,lost,P.BIG)
  const inputMissing=missing.slice()
  const ctx=new Map(raw[0].universe.map((r,i)=>[r.name,raw[1][i]]))
  const prior=Object.fromEntries(ranked.map(r=>[r.coin,[{oi:+ctx.get(r.coin).openInterest,at:now},...[prev[r.coin]??[]].flat().filter(x=>now-x.at<2*H)].slice(0,6)]))
  const bigs=P.candidates(setups).map(s=>({...s,px:ranked.find(r=>r.coin===s.coin).px}))
  const choices=[]
  for(const s of setups){
   const l=quotes.get(s.coin)
   if(why[s.coin]){missing.push(s.coin);continue}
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
  const r={key:Math.floor(now/H),at:now,entry:(Math.floor(now/M)+2)*M,total:ranked.length,eligible,lost,missing,excluded,why,inputMissing,quoteAudit:audit,quoteMetrics:metrics,v:3,checked:setups.length,picks}
  if(!eligible||state.rounds.some(x=>x.key===r.key))throw Error('invalid cycle')
  console.log('cycle',r.key,eligible,missing,shortlist.length,picks.map(p=>[p.model,p.sign,p.coin,p.score]))
  try{
   const sweep=select(ranked,cache,five,now,choices,missing.length>0)
   extra.rounds.unshift({key:r.key,at:now,entry:r.entry,...sweep})
   console.log('liquidity',sweep.count,'missing',sweep.gaps.length,sweep.picks.map(x=>[x.model,x.coin]))
  }catch(e){console.error('Liquidity unavailable',e.message)}
  // Free market baseline: the same snapshot's prices, to compare picks with the average coin later.
  const market=step(read('market.json',{version:1,rounds:[]}),r.key,now,ranked)
  save('market.json',market)
  state.rounds.unshift(r);save('prior.json',prior);log()
  // Pro+: the best large-coin long that passes all three checks, next to the best one without them as a control.
  // Uses closed 4h bars and the prices of this snapshot, so the extra requests cannot change what was knowable at entry.
  try{
   const checked=[],lost=[]
   for(const s of bigs){
    const x=await info(P.request(s.coin,now),27).then(raw=>P.levels(P.rows(raw),now)).catch(()=>null)
    if(!x){lost.push(s.coin);continue}
    const marks=P.marks(x,s.px);checked.push({...s,marks,n:marks.filter(Boolean).length,r4:x.r4,vah:x.vah,adx:x.adx,plus:x.plus,minus:x.minus})
   }
   const best=checked.find(s=>s.n===3),picks=[]
   if(!plusBlocked){
    if(best)picks.push({model:'Pro+',sign:1,coin:best.coin,score:best.base,returns:{}})
    if(checked[0])picks.push({model:'Big',sign:1,coin:checked[0].coin,score:checked[0].base,n:checked[0].n,returns:{}})
   }
   let rs={v:1,status:'incomplete'}
   try{
    if(rotationInput?.slot===Math.floor(now/P.F)*P.F)rs=rotation(rotationInput,best,plusBlocked||lost.length>0)
   }catch{console.warn('rotation unavailable')}
   console.log('rotation',rs.status,rs.missing)
   plus.rounds.unshift({rs,key:r.key,at:now,entry:r.entry,v:1,checked,lost,blocked:plusBlocked,inputMissing,picks})
   console.log('plus',checked.map(s=>[s.coin,s.base,s.n]),lost)
  }catch(e){console.error('Plus unavailable',e.message)}
 }
 await update(state.rounds.filter(r=>Date.now()-r.entry<72*H),api,Date.now())
 await updateExtra(extra.rounds,api,Date.now())
 await update(plus.rounds.filter(r=>Date.now()-r.entry<72*H),api,Date.now(),true).catch(e=>console.error('Plus settle',e.message))
 plus.updated=state.updated;save('plus.json',plus)
 log()
 extra.updated=state.updated
 save('liquidity.json',extra)
}
collect().catch(e=>{console.error(e.message);process.exitCode=1})
