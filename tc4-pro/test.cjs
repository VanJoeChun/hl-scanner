'use strict'
const assert=require('node:assert/strict')
const {evaluate,summary,observations,completed}=require('./metrics.js')
const {settle,periods,update}=require('./settle.cjs')
const {ls,finish,prepare}=require('./rules.cjs')
const H=3600000,M=60000,base=H*500000
const near=(x,y)=>assert(Math.abs(x-y)<1e-8)
const bars=Array.from({length:1440},(_,i)=>({t:base+i*M,s:'COIN',o:100,h:110,l:90,c:101+i/1000}))
const map=new Map(bars.map(x=>[x.t,x]))
for(const h of periods){
 const l=settle(map,base,h,1),s=settle(map,base,h,-1)
 near(l.gross,1+(h*60-1)/1000);near(l.mfe,10);near(s.mae,-10);near(s.gross,-l.gross)
 near(evaluate(l,.045,.03).net,l.gross-.075*(1+l.close/l.entry))
 near(evaluate(s,.045,0).net,s.gross-.045*(1+s.close/s.entry))
}
map.delete(base+60*M);assert(!settle(map,base,4,1));assert(settle(map,base,1,-1))
assert.equal(summary([]).n,0)
assert.equal(summary([{net:0},{net:.1},{net:-1},{net:0}]).rate,25)
near(ls([1,2,3,4],3),4)
const p={model:'TC4',sign:1,returns:{},coin:'COIN'}
const q={...p,model:'Pro',returns:{}}
const rounds=[{at:base-90000,entry:base,picks:[p,q,{...p,sign:-1,returns:{}}]}]
assert.equal(observations(rounds,0,0,true,base).length,2)
const demo={pool:async(x,fn)=>{assert.equal(x.length,1);await fn(x[0])},bars:async()=>bars}
const trials=Array.from({length:12},(_,i)=>({coin:'X',time:base-i*100,tid:i,px:50,sz:45,side:'B'}))
const book={time:base,levels:[[{px:50,sz:200}],[{px:50.01,sz:200}]]}
const idea=()=>({sign:1,coin:'X',rs:.02,parts:[20,20,15,15,0,0,10]})
const live=(b)=>finish(idea(),{funding:'0',openInterest:100},null,trials,b,base)
assert.equal(live(book).score,90);assert.equal(live(book).oi,null)
assert(!live({...book,time:base-40000}));assert(!live({...book,levels:[book.levels[0],[{px:52,sz:200}]]}))
assert.deepEqual(prepare([{coin:'X'}],{},base).lost,['X'])
;(async()=>{
 await update(rounds,{pool:async tasks=>assert.equal(tasks.length,0)},base+H)
 await update(rounds,demo,base+H+6000)
 assert.deepEqual(Object.keys(q.returns),['1'])
 const all=observations(rounds,0,0,false,base)
 assert.equal(completed(all,1,0,0,true).length,2)
 assert.equal(completed(all,1,0,0,false).length,3)
 await update(rounds,demo,base+24*H+6000)
 assert.equal(Object.keys(q.returns).length,4)
 console.log('TC4 Pro tests passed')
})().catch(e=>{console.error(e);process.exit(1)})
