const assert=require('node:assert/strict'),{pivots,inspect,events,select}=require('./signal.cjs')
const {bos,paths,updateExtra}=require('./assess.cjs'),{diagnose,stats,join,netOf}=require('./metrics.js')
const M=60000,F=M*5,base=F*3*1000
const candles=Array.from({length:150},(_,i)=>[base+i*F,100,101,99,100])
candles[120][3]=97;candles[111][2]=107
candles[141][3]=96;candles[143][4]=100.8
assert.equal(pivots(candles,124).lo,undefined)
assert.equal(pivots(candles,125).lo,97)
const now=base+150*F
const bull=inspect(candles,now,100)[0]
assert.equal(bull.stop,96);assert.equal(bull.sign,1);assert.equal(bull.target,107)
assert.deepEqual(inspect([...candles,[now,140,200,1,10]],now,100)[0],bull)
assert.equal(inspect(candles.slice(0,-2),now,100),null)
assert.equal(inspect(candles,now,96).length,0)
const mirror=candles.map(([t,o,h,l,c])=>[t,200-o,200-l,200-h,200-c])
assert.equal(inspect(mirror,now,100)[0].sign,-1)
const pick=select([{coin:'A',px:100}],{A:{day:Math.floor(now/86400000)*86400000,daily:Array(200).fill(100)}},new Map([['A',candles]]),now,[{coin:'A',sign:1,score:80}],false)
assert.equal(pick.picks.length,2)
const map=new Map(Array.from({length:1600},(_,i)=>[base+i*M,{t:base+i*M,s:'A',o:100,c:102,h:103,l:99}]))
let p={sign:1,coin:'A',stop:98,target:104,threshold:101,returns:{}},r={entry:base,picks:[p]}
assert.equal(bos(map,r,p),base+6*M)
map.get(base).h=105;map.get(base).l=97
const both=paths(map,base,1,p)
assert.equal(both.first,'stop');assert.equal(both.stopGross.toFixed(6),"-2.000000");assert.equal(bos(map,r,p),null)
map.get(base).l=99;map.get(base).h=103
assert.equal(paths(map,base,1,{sign:-1,stop:102,target:98}).stopGross.toFixed(6),"-2.000000")
assert.equal(join({rounds:[{...r,at:5}]},{rounds:[{...r,at:6}]}).length,0)
assert.equal(stats([],1,.075).win,null)
;(async()=>{
 await updateExtra([r],{pool:(items,f)=>f(items[0]),bars:async()=>[...map.values()]},base+26*60*M)
 assert.equal(p.after.entry,base+6*M)
 assert.equal(Object.keys(p.after.returns).length,4)
 assert.equal(diagnose([p],24,.075).after.n,1)
 assert.equal(diagnose([p],4,.075).rev,1)
 assert(Math.abs(netOf(p.returns[4],.075)-1.8485)<1e-8)
 map.delete(base+M);assert.equal(paths(map,base,1,p),null)
 console.log('PASS liquidity: pivots, future isolation, direction, overlap, stops, BOS, four horizons')
})().catch(e=>{console.error(e);process.exit(1)})
