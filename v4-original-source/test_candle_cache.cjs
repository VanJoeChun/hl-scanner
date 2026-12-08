'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),K=require('./candle_cache.js');
const ms=C.intervals['15m'],cut=Date.UTC(2026,11,7,12),clone=x=>JSON.parse(JSON.stringify(x));
function rows(asOf,count=220){
  const end=Math.floor(asOf/ms)*ms;
  return Array.from({length:count},(_,i)=>{const t=end-(count-i)*ms,c=100+t/ms/1e6;return {t,T:t+ms-1,o:c-.01,h:c+.2,l:c-.2,c,v:10};});
}
function store(){const values=new Map();return {values,async get(k){return clone(values.get(k)||null);},async set(k,v){values.set(k,clone(v));}};}
function fetcher(calls){return async(coin,iv,start,end,context)=>{calls.push({coin,iv,start,end,context});return rows(end,Math.ceil((Math.floor(end/ms)*ms-start)/ms));};}
test('cold lookup then same-bar memory hit makes one full request and caches completed bars only',async()=>{
 const calls=[],disk=store(),cache=K.create({fetchRows:fetcher(calls),store:disk,now:()=>cut});
 const first=await cache.get('X','15m',cut+1234,'scan-1'),second=await cache.get('X','15m',cut+4000,'scan-2');
 assert.deepEqual(first,second);assert.equal(calls.length,1);assert.equal(calls[0].start,cut+1234-220*ms);assert.equal(calls[0].context,'scan-1');
 assert.deepEqual(cache.stats,{memoryHits:1,diskHits:0,coldFetches:1,deltaFetches:0,storageErrors:0});assert.equal(disk.values.get('X|15m').rows.length,220);
});
test('a fresh instance reuses persisted data across reload with no market request',async()=>{
 const disk=store();await K.create({fetchRows:async()=>rows(cut),store:disk}).get('X','15m',cut);
 const cache=K.create({fetchRows:async()=>{throw Error('unnecessary fetch');},store:disk});
 assert.deepEqual(await cache.get('X','15m',cut+5000),rows(cut));assert.equal(cache.stats.diskHits,1);assert.equal(cache.stats.coldFetches,0);
});
test('delta fetch uses two overlapping bars and produces exactly the cold220-bar result',async()=>{
 const calls=[],cache=K.create({fetchRows:fetcher(calls)});await cache.get('X','15m',cut);
 const updated=await cache.get('X','15m',cut+3*ms+5000,{token:2});
 assert.equal(calls.length,2);assert.equal(calls[1].start,cut-2*ms);assert.deepEqual(calls[1].context,{token:2});
 assert.deepEqual(updated,rows(cut+3*ms));assert.equal(updated.length,220);assert.equal(cache.stats.deltaFetches,1);
});
test('fresh overlapping revisions replace cached bars while conflicts inside one response still fail',async()=>{
 let n=0;const cache=K.create({fetchRows:async(_c,_i,start,end)=>{n++;const r=rows(end,n===1?220:3);if(n===2){r[0].v=99;}return r;}});
 await cache.get('X','15m',cut);const r=await cache.get('X','15m',cut+ms);assert.equal(r.at(-3).v,99);
 const bad=K.create({fetchRows:async(_c,_i,_s,end)=>{const r=rows(end);return [...r,{...r.at(-1),v:22}];}});
 await assert.rejects(bad.get('X','15m',cut),/서로 다른 중복/);
});
test('damaged, duplicated, out-of-order and future cache snapshots fall back to a full request',async()=>{
 for(const mutate of [r=>{r[10].h=0;},r=>{r[10]=clone(r[9]);},r=>{[r[5],r[6]]=[r[6],r[5]];},r=>{for(const k of r){k.t+=ms;k.T+=ms;}}]){
   const disk=store(),saved=rows(cut);mutate(saved);disk.values.set('X|15m',{schema:1,coin:'X',interval:'15m',rows:saved});
   const calls=[],cache=K.create({fetchRows:fetcher(calls),store:disk});assert.deepEqual(await cache.get('X','15m',cut),rows(cut));assert.equal(cache.stats.coldFetches,1);assert.equal(calls[0].start,cut-220*ms);
 }
});
test('snapshots older than48 bars use the original full window',async()=>{
 const calls=[],cache=K.create({fetchRows:fetcher(calls)});await cache.get('X','15m',cut);await cache.get('X','15m',cut+49*ms);
 assert.equal(cache.stats.coldFetches,2);assert.equal(cache.stats.deltaFetches,0);assert.equal(calls[1].start,cut+49*ms-220*ms);
});
test('failed or incomplete delta never falls back to stale cached success',async()=>{
 for(const fail of [()=>{throw Error('network');},end=>rows(end-ms,3)]){
   let count=0;const cache=K.create({fetchRows:async(_c,_i,_s,end)=>++count===1?rows(end):fail(end)});
   await cache.get('X','15m',cut);await assert.rejects(cache.get('X','15m',cut+ms));
   assert.equal(count,2);assert.equal(cache.stats.deltaFetches,1);
   assert.deepEqual(await cache.get('X','15m',cut),rows(cut));
 }
});
test('unfinished extreme bar is excluded and insufficient history is not cached as valid',async()=>{
 const disk=store(),cache=K.create({store:disk,fetchRows:async()=>[...rows(cut),{t:cut,T:cut+ms-1,o:1,h:1e9,l:.1,c:1e8,v:100}]});
 const r=await cache.get('X','15m',cut+2000);assert.equal(r.length,220);assert.ok(r.at(-1).c<1000);assert.equal(disk.values.get('X|15m').rows.at(-1).t,cut-ms);
 const emptyDisk=store(),bad=K.create({store:emptyDisk,fetchRows:async()=>rows(cut,149)});await assert.rejects(bad.get('NEW','15m',cut),/완료봉 부족/);assert.equal(emptyDisk.values.size,0);
});
test('storage failures disable disk but preserve in-memory scans and stats callbacks cannot break results',async()=>{
 for(const phase of ['get','set']){
   const disk={async get(){if(phase==='get')throw Error('private mode');return null;},async set(){throw Error('quota');}};
   const calls=[],cache=K.create({store:disk,fetchRows:fetcher(calls),onStats:()=>{throw Error('UI gone');}});
   await cache.get('X','15m',cut);await cache.get('X','15m',cut+1000);assert.equal(cache.stats.storageErrors,1);assert.equal(cache.stats.memoryHits,1);assert.equal(calls.length,1);
 }
});
test('callers cannot mutate retained memory through returned arrays',async()=>{
 const cache=K.create({fetchRows:async()=>rows(cut)}),r=await cache.get('X','15m',cut);r[0].c=-1;r.pop();
 assert.deepEqual(await cache.get('X','15m',cut),rows(cut));
});
test('unavailable IndexedDB adapter rejects and create safely falls back to memory',async()=>{
 const disk=K.createIndexedDBStore(undefined);await assert.rejects(disk.get('x'),/unavailable/);
 const cache=K.create({store:disk,fetchRows:async()=>rows(cut)});assert.equal((await cache.get('X','15m',cut)).length,220);assert.equal(cache.stats.storageErrors,1);
});
test('unsupported intervals and invalid cutoff fail before invoking the market adapter',async()=>{
 let calls=0;const cache=K.create({fetchRows:async()=>{calls++;return rows(cut);}});
 await assert.rejects(cache.get('X','toString',cut),/Invalid/);await assert.rejects(cache.get('X','15m',Infinity),/Invalid/);assert.equal(calls,0);
});
test('six-hour full refresh runs even when the daily completed-bar end has not changed',async()=>{
 const day=C.intervals['1d'],disk=store(),calls=[];let clock=cut;
 const daily=asOf=>{const end=Math.floor(asOf/day)*day;return Array.from({length:220},(_,i)=>({t:end-(220-i)*day,T:end-(219-i)*day-1,o:100,h:101,l:99,c:100,v:10}));};
 const cache=K.create({store:disk,now:()=>clock,fetchRows:async(_c,_iv,start,end)=>{calls.push({start,end});return daily(end);}});
 await cache.get('X','1d',cut);clock=cut+K.FULL_REFRESH_MS;await cache.get('X','1d',clock);
 assert.equal(Math.floor(cut/day),Math.floor(clock/day));assert.equal(cache.stats.coldFetches,2);assert.equal(cache.stats.memoryHits,0);assert.equal(calls[1].start,clock-220*day);
 assert.equal(disk.values.get('X|1d').fullFetchedAt,clock);
});
test('delta writes preserve the original full-fetch clock instead of extending its six-hour lifetime',async()=>{
 const disk=store(),calls=[];let clock=cut;
 const cache=K.create({store:disk,now:()=>clock,fetchRows:fetcher(calls)});
 await cache.get('X','15m',clock);clock=cut+3*3600000;await cache.get('X','15m',clock);
 assert.equal(cache.stats.deltaFetches,1);assert.equal(disk.values.get('X|15m').savedAt,clock);assert.equal(disk.values.get('X|15m').fullFetchedAt,cut);
 clock=cut+K.FULL_REFRESH_MS;await cache.get('X','15m',clock);
 assert.equal(cache.stats.coldFetches,2);assert.equal(cache.stats.deltaFetches,1);assert.equal(calls[2].start,clock-220*ms);assert.equal(disk.values.get('X|15m').fullFetchedAt,clock);
});
test('legacy schema1 savedAt provides the historical-refresh clock when fullFetchedAt is absent',async()=>{
 const disk=store(),calls=[];disk.values.set('X|15m',{schema:1,coin:'X',interval:'15m',rows:rows(cut),savedAt:cut-K.FULL_REFRESH_MS});
 const cache=K.create({store:disk,now:()=>cut,fetchRows:fetcher(calls)});await cache.get('X','15m',cut);
 assert.equal(calls.length,1);assert.equal(cache.stats.coldFetches,1);assert.equal(disk.values.get('X|15m').fullFetchedAt,cut);
});
