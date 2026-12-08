'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const C=require('./core.js'),P=require('./paper.js'),X=require('./comparison.js');
const source=fs.readFileSync(path.join(__dirname,'test_observer.cjs'),'utf8'),marker=source.indexOf("test('paused recommendations");assert.ok(marker>0);
let prefix=source.slice(0,marker)
  .replace('function harness(store=memoryStore(),start=START){','function harness(store=memoryStore(),start=START,getRiskState,onFetch){')
  .replace('const env={store,','const env={getRiskState,store,')
  .replace('calls.push({url,options,body});','calls.push({url,options,body});onFetch?.(body);');
assert.ok(prefix.includes('const env={getRiskState,store,'));assert.ok(prefix.includes('onFetch?.(body)'));
const filename=path.join(__dirname,'__v6_observer_risk_adapter_virtual.cjs'),adapter=new Module(filename,module);adapter.filename=filename;adapter.paths=Module._nodeModulePaths(__dirname);adapter._compile(prefix+'\nmodule.exports={harness,memoryStore,recommendation,START};\n',filename);
const {harness,memoryStore,recommendation,START}=adapter.exports;
const clear=()=>({available:true,blockedSides:[],until:{L:null,S:null},events:[],reasons:[]});
function timedRecommendation(at,side='L'){
  const raw=recommendation(at),signal={...raw.selected.plan.signal,side,o20:side==='L'?99.8:100.2,timingExpiresAt:(Math.floor(at/60000)+1)*60000};
  delete signal.closedTimes['1m']; // Actual app base signals contain the original four timeframes.
  const plan=C.buildPlan(signal,raw.selected.plan.book,{},at);assert.equal(plan.valid,true,plan.reasons.join('; '));
  return {...raw,selected:{signal,plan},rows:[{coin:signal.coin,signal}]};
}
function statuses(controller){const s=controller.snapshot(),p=s.comparison.pairs[0];return [s.episodes[0].status,p.baseline.status,p.candidate.status];}
async function noFillsAndReplay(h,reason){
  const out=await h.controller.exportData();assert.equal(out.account.events.filter(e=>e.type==='entry_fill').length,0);
  const accounts=[out.account,...out.comparison.pairs.flatMap(p=>[JSON.parse(p.baseline),JSON.parse(p.candidate)])];
  for(const a of accounts){assert.equal(a.events.filter(e=>e.type==='entry_fill').length,0);assert.ok(a.events.some(e=>e.type==='status'&&e.data.status==='unfilled'&&e.data.reason===reason));}
  P.importAccount(JSON.stringify(out.account),out.exportedAt);X.importState(out.comparison,out.exportedAt);
}

test('v6 stop recorded after first touch cancels A and both paired pending entries before a later fill',async()=>{
  const state=clear(),h=harness(memoryStore(),START,()=>structuredClone(state));await h.controller.start();await h.controller.attachScan(timedRecommendation(h.time));await h.poll();assert.deepEqual(statuses(h.controller),['pending','pending','pending']);
  state.blockedSides=['L'];state.until.L=h.time+900000;await h.poll();assert.deepEqual(statuses(h.controller),['unfilled','unfilled','unfilled']);await noFillsAndReplay(h,'manual_same_side_cooldown');await h.controller.pause();
});

test('v6 blocks pending entries if risk becomes unavailable or its reader throws',async()=>{
  for(const throws of [false,true]){
    let unavailable=false;const h=harness(memoryStore(),START,()=>{if(unavailable){if(throws)throw Error('local storage unavailable');return {...clear(),available:false};}return clear();});
    await h.controller.start();await h.controller.attachScan(timedRecommendation(h.time));unavailable=true;await h.poll();assert.deepEqual(statuses(h.controller),['unfilled','unfilled','unfilled']);await noFillsAndReplay(h,'manual_risk_unavailable');await h.controller.pause();
  }
});

test('v6 long-side cooldown does not suppress an eligible short entry in A or either paired arm',async()=>{
  const state={...clear(),blockedSides:['L'],until:{L:START+900000,S:null}},h=harness(memoryStore(),START,()=>structuredClone(state));h.price(100.05,100);
  await h.controller.start();await h.controller.attachScan(timedRecommendation(h.time,'S'));await h.poll();await h.poll();assert.deepEqual(statuses(h.controller),['open','open','open']);
  const out=await h.controller.exportData();assert.equal(out.account.events.filter(e=>e.type==='entry_fill').length,1);assert.equal(out.account.events.filter(e=>e.type==='status'&&e.data.reason==='manual_same_side_cooldown').length,0);await h.controller.pause();
});

test('v6 manual cooldown preserves already-open positions and their accounting',async()=>{
  const state=clear(),h=harness(memoryStore(),START,()=>structuredClone(state));await h.controller.start();await h.controller.attachScan(timedRecommendation(h.time));await h.poll();await h.poll();assert.deepEqual(statuses(h.controller),['open','open','open']);
  const before=await h.controller.exportData(),entry=before.account.events.find(e=>e.type==='entry_fill');state.blockedSides=['L'];state.until.L=h.time+900000;await h.poll();assert.deepEqual(statuses(h.controller),['open','open','open']);
  const after=await h.controller.exportData();assert.deepEqual(after.account.events.find(e=>e.type==='entry_fill'),entry);assert.equal(after.account.events.filter(e=>e.type==='exit_fill').length,0);assert.equal(after.account.events.filter(e=>e.type==='status'&&e.data.reason==='manual_same_side_cooldown').length,0);await h.controller.pause();
});

test('v6 rechecks the stop guard after public data arrives and before applying the observation',async()=>{
  const state=clear();let stopOnQuote=false;
  const h=harness(memoryStore(),START,()=>structuredClone(state),body=>{if(stopOnQuote&&body.type==='l2Book'){state.blockedSides=['L'];state.until.L=START+900000;}});
  await h.controller.start();await h.controller.attachScan(timedRecommendation(h.time));stopOnQuote=true;await h.poll();assert.deepEqual(statuses(h.controller),['unfilled','unfilled','unfilled']);await noFillsAndReplay(h,'manual_same_side_cooldown');await h.controller.pause();
});
