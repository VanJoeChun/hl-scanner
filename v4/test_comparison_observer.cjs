'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),C=require('./core.js'),P=require('./paper.js'),{createController,PROTOCOL}=require('./observer.js');
const clone=x=>JSON.parse(JSON.stringify(x)),START=Date.UTC(2026,11,7,12,1);
function store(initial){let state=initial?clone(initial):{revision:0,payload:null,events:[],scans:[]};return {load:async()=>clone(state),save:async(r,p,e,s=[])=>{assert.equal(r,state.revision);assert.deepEqual(e.slice(0,state.events.length),state.events);state={revision:r+1,payload:clone(p),events:clone(e),scans:[...state.scans,...clone(s)]};return r+1;},get state(){return clone(state);}};}
function record(time=START,id='scan',coin='TEST'){
 const signal={coin,side:'L',score:6,criteria:[],asOf:time,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(time/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:0,fundingObservedAt:time},book={coin,time,receivedAt:time,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]},plan=C.buildPlan(signal,book,{},time);
 return {id,finishedAt:time,selected:{signal,plan},rows:[],errors:[]};
}
function env(db,start=START){let now=start,n=0;const timers=new Map(),calls=[];const options={store:db,now:()=>now,setTimeout:(f,delay)=>{const id=++n;timers.set(id,{f,at:now+delay});return id;},clearTimeout:id=>timers.delete(id),fetch:async(url,opts)=>{const body=JSON.parse(opts.body);calls.push(body);const data=body.type==='metaAndAssetCtxs'?[{universe:[{name:'TEST'},{name:'OTHER'}]},[{markPx:'99.97',oraclePx:'99.97'},{markPx:'99.97',oraclePx:'99.97'}]]:body.type==='l2Book'?{coin:body.coin,time:now,levels:[[{px:'99.95',sz:'100'}],[{px:'99.97',sz:'100'}]]}:[];return {ok:true,json:async()=>data};}};return {options,calls,get now(){return now;},poll:async()=>{const [id,item]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];timers.delete(id);now=item.at;await item.f();}};}
test('controller records same source pair despite original portfolio capital_busy and shares context/books',async()=>{
 const db=store(),h=env(db),controller=createController(h.options);await controller.start();
 await controller.attachScan(record(h.now));await h.poll();await h.poll();
 assert.equal(controller.snapshot().episodes[0].status,'open');
 await controller.attachScan(record(h.now,'other','OTHER'));await h.poll();await h.poll();
 const snapshot=controller.snapshot();assert.equal(snapshot.episodes.find(x=>x.coin==='OTHER').reason,'capital_busy');
 assert.equal(snapshot.comparison.pairs.length,2);assert.equal(snapshot.comparison.pairs.find(x=>x.coin==='OTHER').baseline.status,'open');assert.equal(snapshot.comparison.pairs.find(x=>x.coin==='OTHER').candidate.status,'open');
 assert.equal(h.calls.filter(x=>x.type==='metaAndAssetCtxs').length,4);assert.equal(h.calls.filter(x=>x.type==='l2Book').length,6);
 const exported=await controller.exportData();assert.equal(exported.protocol.id,PROTOCOL.id);assert.equal(exported.comparison.protocol.mode,'paired_shadow');assert.equal(exported.scans[1].comparison.pairId,snapshot.comparison.pairs[1].id);
 await controller.pause();
});
test('restoring legacy payload adds empty comparison namespace without rewriting existing A events',async()=>{
 const account=P.createAccount({},START),oldEvents=clone(account.events),initial={revision:1,payload:{account:P.exportAccount(account),protocol:PROTOCOL,observer:{oracleSamples:[],fundingFetchAt:{},fundingEvidence:[],lastObservedAt:null}},events:oldEvents,scans:[]},db=store(initial),h=env(db),controller=createController(h.options);
 await controller.init();assert.equal(controller.snapshot().ready,true);assert.deepEqual(db.state.events,oldEvents);assert.equal(controller.snapshot().comparison.pairs.length,0);assert.equal(db.state.payload.protocol.id,PROTOCOL.id);assert.equal(db.state.payload.comparison.protocol.mode,'paired_shadow');
});
test('comparison event ledgers survive controller restart and keep both gaps provisional',async()=>{
 const db=store(),h=env(db),controller=createController(h.options);await controller.start();await controller.attachScan(record(h.now));await h.poll();await h.poll();const original=await controller.exportData();
 const h2=env(db,h.now+60000),restored=createController(h2.options);await restored.init();const snapshot=restored.snapshot();assert.equal(snapshot.ready,true);assert.equal(snapshot.running,false);assert.equal(snapshot.comparison.pairs.length,1);assert.ok(snapshot.comparison.pairs[0].baseline.quality.length);assert.ok(snapshot.comparison.pairs[0].candidate.quality.length);
 const next=await restored.exportData();for(const key of ['baseline','candidate']){const old=JSON.parse(original.comparison.pairs[0][key]).events,current=JSON.parse(next.comparison.pairs[0][key]).events;assert.deepEqual(current.slice(0,old.length),old);}
});
