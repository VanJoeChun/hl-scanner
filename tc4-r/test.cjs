'use strict'
const assert=require('node:assert/strict'),compare=require('./stats.js'),{rotation,prepareRS,series}=require('./rotation.cjs'),{BIG,F}=require('../tc4-live/plus.js'),{update}=require('../tc4-pro/settle.cjs')
const H=36e5,T=1800000000000,prices=Object.fromEntries(BIG.map(c=>[c,Array(23).fill(100)]))
prices.ETH[18]=98;prices.ETH[22]=105
const input={prices,slot:T}
assert.equal(rotation(input,{coin:'ETH'},false).status,'pass')
assert.equal(rotation(input,{coin:'BTC'},false).status,'reject')
assert.equal(rotation(input,null,false).status,'wait')
assert.equal(rotation(input,null,true).status,'incomplete')
assert.equal(rotation({...input,prices:{...prices,SOL:null}},null,false).status,'incomplete')
const a=Array.from({length:96},(_,i)=>[T+(i-96)*H,1,1,i+1])
assert.equal(series([...a,[T,1,1,12345]],T).at(-1),96)
assert.equal(series(a.slice(0,-1),T),null)
function round(key,pass,close){
 const x={entry:100,close,hourly:[120,...Array(23).fill(close)]}
 return {key,at:key*H,entry:key*H+60000,rs:{v:1,status:pass?'pass':'reject',coin:pass?'ETH':null},picks:[{model:'Pro+',sign:1,coin:'ETH',returns:close?{24:x}:{}}]}
}
const r=compare([round(25,true,100),round(1,true,90),round(0,false,110),{key:-1}])
assert.equal(r.base.n,2);assert.equal(r.rs.n,2);assert.equal(r.base.win,.5);assert.equal(r.rs.win,0)
assert(Math.abs(r.base.net-((1.1-.00075*2.1)*.9985-1))<1e-9)
assert(r.rs.dd<-.24);assert.equal(compare([round(1,true,110)],4).rs.n,0)
assert.equal(compare([round(0,true,null)],1,H).rs.pending,1)
assert.equal(compare([round(0,true,null)],1,25*H).rs.missing,1)
;(async()=>{
 const fake={pool:async(arr,f)=>Promise.all(arr.map(f)),bars:async(c,iv,t,e)=>a.map(([at,,,x])=>({s:c,t:at,T:at+H-1,o:100,h:101,l:99,c:x}))}
 const u=await prepareRS({},T+1,fake);assert.equal(u.prices.BTC.at(-1),96)
 const q=round(0,true,null)
 await update([q],{...fake,bars:async()=>Array.from({length:1440},(_,i)=>({t:q.entry+i*60000,o:100,l:90,h:110,c:101,s:'ETH'}))},26*H,true)
 assert.equal(compare([q]).rs.n,1)
 console.log('PASS R selection, complete peers, no future bar, nonoverlap, fees, hourly drawdown and settlement')
})()
