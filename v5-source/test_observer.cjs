'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),P=require('./paper.js'),{createController}=require('./observer.js');
const clone=x=>JSON.parse(JSON.stringify(x)),START=Date.UTC(2026,11,7,12,1,0);
function memoryStore(){let state={revision:0,payload:null,scans:[],events:[]},fail=false;return {async load(){return clone(state);},async save(revision,payload,events,scans=[]){if(fail)throw Error('quota failure');assert.equal(revision,state.revision,'CAS');assert.deepEqual(events.slice(0,state.events.length),state.events);state={revision:revision+1,payload:clone(payload),events:clone(events),scans:[...state.scans,...clone(scans)]};return state.revision;},get state(){return clone(state);},set fail(x){fail=x;}};}
function harness(store=memoryStore(),start=START){
  let time=start,hidden=false,bookPx=99.97,markPx=99.98,contextFails=false,fundingRows=[];const timers=new Map(),calls=[],handlers={};let serial=0;
  const env={store,now:()=>time,setTimeout:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:time+ms});return id;},clearTimeout:id=>timers.delete(id),document:{get hidden(){return hidden;},addEventListener:(name,fn)=>{handlers[name]=fn;}},eventTarget:{addEventListener:(name,fn)=>{handlers[name]=fn;}},fetch:async(url,options)=>{
    const body=JSON.parse(options.body);calls.push({url,options,body});
    assert.equal(url,'https://api.hyperliquid.xyz/info');assert.equal(options.credentials,'omit');assert.deepEqual(Object.keys(options.headers),['Content-Type']);
    if(contextFails)throw Error('offline');
    const data=body.type==='metaAndAssetCtxs'?[{universe:[{name:'TEST',szDecimals:2,maxLeverage:10}]},[{markPx:String(markPx),oraclePx:String(markPx)}]]:body.type==='l2Book'?{coin:'TEST',time,levels:[[{px:String(bookPx-.02),sz:'100'}],[{px:String(bookPx),sz:'100'}]]}:body.type==='fundingHistory'?fundingRows:null;
    assert.notEqual(data,null,'only public allowlisted requests');return {ok:true,json:async()=>data};
  }};
  const controller=createController(env);
  return {controller,store,calls,handlers,async poll(){const pending=[...timers].filter(([,x])=>x.at-time>=0&&x.at-time<=5000).sort((a,b)=>a[1].at-b[1].at)[0];assert.ok(pending,'scheduled poll');timers.delete(pending[0]);time=Math.max(time,pending[1].at);await pending[1].fn();},get time(){return time;},advance:ms=>time+=ms,set hidden(v){hidden=v;},set fail(v){contextFails=v;},set funding(v){fundingRows=v;},price:(book,mark)=>{bookPx=book;markPx=mark;}};
}
function recommendation(now,id='scan-1'){
  const signal={coin:'TEST',side:'L',score:6,criteria:[],asOf:now,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(now/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:0,fundingObservedAt:now};
  const book={coin:'TEST',time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]};
  const plan=C.buildPlan(signal,book,{},now);assert.equal(plan.valid,true,plan.reasons.join(','));
  return {id,version:'hl-mobile-v5.0.0',finishedAt:now,selected:{signal,plan},rows:[{coin:'TEST',signal}],errors:[]};
}
test('paused recommendations preserve full scan but never receive retroactive fills',async()=>{
  const h=harness();await h.controller.attachScan(recommendation(h.time));let snapshot=h.controller.snapshot();assert.equal(snapshot.scansCount,1);assert.equal(snapshot.episodes[0].status,'observer_paused');await h.controller.start();await h.poll();assert.equal(h.calls.length,0);const exported=await h.controller.exportData();assert.deepEqual(exported.scans[0].record.rows[0].coin,'TEST');await h.controller.pause();
});
test('active pending episode receives fresh mark and books, delayed entry, durable events and isolated export',async()=>{
  const h=harness();await h.controller.start();await h.controller.attachScan(recommendation(h.time));await h.poll();assert.equal(h.controller.snapshot().episodes[0].status,'pending');await h.poll();assert.equal(h.controller.snapshot().episodes[0].status,'open');assert.ok(h.controller.snapshot().fees>0);assert.equal(h.calls.length,4);const exported=await h.controller.exportData();assert.ok(exported.account.events.some(e=>e.type==='entry_fill'));assert.equal(exported.protocol.capital,200);assert.equal(exported.protocol.ordersEnabled,false);exported.scans[0].record.rows=[];assert.equal((await h.controller.exportData()).scans[0].record.rows.length,1);await h.controller.pause();
});
test('same episode on repeated scans is deduplicated while both original scans survive',async()=>{
  const h=harness();await h.controller.start();await h.controller.attachScan(recommendation(h.time));await h.controller.attachScan(recommendation(h.time,'scan-2'));assert.equal(h.controller.snapshot().episodeCount,1);assert.equal(h.controller.snapshot().scansCount,2);await h.controller.pause();
});
test('reload of an active durable account records a gap and does not reject valid old evidence',async()=>{
  const h=harness();await h.controller.start();await h.controller.attachScan(recommendation(h.time));await h.poll();await h.poll();const reloaded=harness(h.store,h.time+60000);await reloaded.controller.init();assert.equal(reloaded.controller.snapshot().ready,true);assert.ok(reloaded.controller.snapshot().gapCount>0);assert.equal(reloaded.controller.snapshot().running,false);await h.controller.pause();
});
test('storage rejection stops observation and preserves prior durable revision',async()=>{
  const h=harness();await h.controller.start();const previous=h.store.state;h.store.fail=true;await assert.rejects(h.controller.attachScan(recommendation(h.time)),/quota/);assert.equal(h.controller.snapshot().running,false);assert.deepEqual(h.store.state,previous);assert.match(h.controller.snapshot().storageStatus,/失敗|실패/);
});
test('network errors mark pending recommendation as a gap rather than a fabricated fill',async()=>{
  const h=harness();await h.controller.start();await h.controller.attachScan(recommendation(h.time));h.fail=true;await h.poll();assert.equal(h.controller.snapshot().episodes[0].status,'observation_gap');assert.ok(h.controller.snapshot().gapCount>0);assert.equal((await h.controller.exportData()).account.events.filter(e=>e.type==='entry_fill').length,0);await h.controller.pause();
});
test('hidden page pauses controller and records a gap without using stale quotes',async()=>{
  const h=harness();await h.controller.start();await h.controller.attachScan(recommendation(h.time));h.hidden=true;h.handlers.visibilitychange();await h.controller.exportData();assert.equal(h.controller.snapshot().running,false);assert.equal(h.controller.snapshot().episodes[0].status,'observation_gap');assert.equal(h.calls.length,0);
});
test('no-selection and failed scans remain exportable without inventing recommendations',async()=>{
  const h=harness();await h.controller.attachScan({id:'empty',finishedAt:h.time,selected:null,status:'no_match',rows:[],errors:[]});assert.equal(h.controller.snapshot().episodeCount,0);assert.equal((await h.controller.exportData()).scans[0].paper.status,'no_selection');
});
test('restored event/projection mismatch fails closed without overwriting durable source',async()=>{
  const h=harness();await h.controller.init();const source=h.store.state;const malicious={load:async()=>({...clone(source),events:[]}),save:async()=>{throw Error('must never save corrupted data');}};const second=harness(malicious);await second.controller.init();assert.equal(second.controller.snapshot().ready,false);assert.match(second.controller.snapshot().error,/일치하지/);
});
test('official-style hour plus76ms funding row is normalized with raw provenance and amount estimate',async()=>{
  const boundary=Date.UTC(2026,11,7,13),h=harness(memoryStore(),boundary-20000);
  h.funding=[{coin:'TEST',time:boundary+76,fundingRate:'0.0001',premium:'0'}];
  await h.controller.start();await h.controller.attachScan(recommendation(h.time));
  for(let i=0;i<11;i++)await h.poll();
  const e=await h.controller.exportData(),payments=e.account.events.filter(x=>x.type==='funding_estimate');
  assert.equal(payments.length,1);assert.equal(payments[0].data.historyTime,boundary);assert.equal(e.observer.fundingEvidence[0].rawTime,boundary+76);
  assert.ok(h.controller.snapshot().funding<0);assert.equal(h.controller.snapshot().fundingUnknown,0);assert.equal(h.controller.snapshot().fundingEstimatedCount,1);assert.equal(h.controller.snapshot().episodes[0].netStatus,'provisional');await h.controller.pause();
});
