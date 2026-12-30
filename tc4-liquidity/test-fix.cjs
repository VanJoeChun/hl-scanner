'use strict'
// Offline checks for the collection fixes. No network.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
process.env.TC4_DATA=fs.mkdtempSync(path.join(os.tmpdir(),'tc4-'))
const R=require('../tc4-pro/rules.cjs'),{settle,bridge,holes,update}=require('../tc4-pro/settle.cjs'),{select}=require('./signal.cjs'),{updateExtra}=require('./assess.cjs')
const M=60000,H=60*M,D=24*H,base=D*20000
// Open interest history
const now=base+10*H
assert.equal(R.pastOi([{oi:5,at:now-13*M},{oi:7,at:now-55*M},{oi:9,at:now-85*M}],now).oi,7)
assert.equal(R.pastOi({oi:3,at:now-60*M},now).oi,3)
assert.equal(R.pastOi([{oi:5,at:now-13*M}],now),null);assert.equal(R.pastOi(undefined,now),null)
// Listing day and permanent holes do not stop the other coins, an outage still does
const day=Math.floor(now/D)*D,ok={day,daily:Array.from({length:260},(_,i)=>100+i)}
const rk=[{coin:'NEW',px:1},{coin:'HOLE',px:1},{coin:'UP',px:400}]
const c={NEW:{day,fresh:true,daily:[]},HOLE:{day,gap:true,daily:[1]},UP:ok}
let p=R.prepare(rk,c,now)
assert.deepEqual(p.lost,[]);assert.deepEqual(p.excluded,['NEW','HOLE']);assert.equal(p.baseline[0].coin,'UP');assert.equal(p.eligible,1)
assert.deepEqual(R.prepare(rk,{UP:ok},now).lost,['NEW','HOLE'])
assert.deepEqual(select(rk.slice(0,2),c,new Map(),now,[],false).gaps,[])
// Missing minutes
const make=(skip,len=24*60)=>new Map(Array.from({length:len},(_,i)=>i).filter(i=>!skip.includes(i)).map(i=>[base+i*M,{t:base+i*M,s:'X',o:100,h:101,l:99,c:100+i/1e4}]))
let m=make([70,71,500]);const late=base+24*H+11*M
assert.equal(settle(m,base,4,1),null);assert.equal(bridge(m,base,4,base+4*H+5*M),0);assert.equal(bridge(m,base,4,late),2)
assert.equal(holes(m,base,4),2);assert(settle(m,base,4,1));assert.equal(settle(m,base,24,1),null);assert.equal(bridge(m,base,24,late),1);assert.equal(holes(m,base,24),3)
assert.equal(bridge(make([10]),base,1,late),1);assert.equal(bridge(make([0]),base,1,late),0);assert.equal(bridge(make([10,11,12,13,14,15]),base,1,late),0);assert.equal(bridge(make([10,20]),base,1,late),0)
const {step}=require('./market.cjs'),mk={rounds:[]}
step(mk,1,base,[{coin:'A',px:100},{coin:'B',px:50}]);step(mk,2,base+H+5*M,[{coin:'A',px:102},{coin:'B',px:50},{coin:'C',px:1}])
assert.equal(mk.rounds[1].ret[1].mean,1);assert.equal(mk.rounds[1].ret[1].n,2)
step(mk,3,base+3*H,[{coin:'A',px:1}]);assert.equal(mk.rounds[2].ret[4],undefined);step(mk,4,base+26*H,[{coin:'A',px:1}]);assert.equal(mk.rounds[3].px,undefined)
// Rule v3 depth: measured by distance from mid, not by number of levels
const lv=(n,step,usd)=>[1,-1].map(k=>Array.from({length:n},(_,i)=>({px:String(100-k*(.005+i*step)),sz:String(usd/100)})))
const fine=lv(20,.004,600),coarse=[[{px:'99.98',sz:'4'},...lv(4,.5,3000)[0].slice(1)],[{px:'100.02',sz:'4'},...lv(4,.5,3000)[1].slice(1)]],one=[lv(20,.004,600)[0],lv(2,.004,100)[1]]
assert(R.deep({levels:fine}));assert(!R.deep({levels:coarse}));assert(!R.deep({levels:one}))
assert(fine.some(s=>R.sum(s.slice(0,5).map(l=>l.px*l.sz))<5000));assert(coarse.every(s=>R.sum(s.slice(0,5).map(l=>l.px*l.sz))>=5000))
;(async()=>{
 const rows=[...make([70,71,500]).values()],q={coin:'X',sign:1,returns:{}},api={pool:async(x,f)=>{for(const i of x)await f(i)},bars:async()=>rows.map(x=>({...x}))}
 await update([{entry:base,picks:[q]}],api,late)
 assert.deepEqual(Object.keys(q.returns),['1','4','12','24']);assert.equal(q.returns[1].filled,undefined);assert.equal(q.returns[4].filled,2);assert.equal(q.returns[24].filled,3)
 const x={coin:'X',sign:1,stop:90,target:120,returns:{}};await updateExtra([{entry:base,picks:[x]}],api,late)
 assert.equal(Object.keys(x.returns).length,4);assert.equal(x.returns[12].filled,3)
 console.log('PASS fixes: OI history, listing day, holes, bridged minutes, market baseline, depth rule')
})().catch(e=>{console.error(e);process.exit(1)})
