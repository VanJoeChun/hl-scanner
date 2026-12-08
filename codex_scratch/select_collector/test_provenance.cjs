'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib');
const R=require('./runner.cjs');
const T=Date.UTC(2026,11,8,12,8),clone=x=>JSON.parse(JSON.stringify(x));
function metadata(at,premium='0.2',funding='0.00001'){
  return {request:{type:'metaAndAssetCtxs'},receivedAt:at,response:[{universe:[{name:'TEST',szDecimals:2,maxLeverage:10}]},[{funding,premium,openInterest:'200',markPx:'100',oraclePx:'100',dayNtlVlm:'2000000'}]]};
}
function record(){return {id:'first-admission',finishedAt:T,selected:{plan:{coin:'TEST',side:'L',signal:{closedAt:T-1,funding:.00001,fundingObservedAt:T-500},book:{receivedAt:T-100}}}};}

test('source context is the final actual pre-quote metadata with matching funding, never a later observation',()=>{
  const raw=[metadata(T-10000,'old'),metadata(T-1000,'correct'),metadata(T-750,'wrong-funding','0.00002'),metadata(T-400,'after-funding-receipt'),metadata(T+1,'future')];
  const r=R.sourceContext({raw},record());assert.equal(r.rawEntryIndex,1);assert.equal(r.premium,'correct');assert.equal(r.receivedAt,T-1000);
});
test('missing original metadata stays unavailable rather than substituting current/future context',()=>{
  assert.equal(R.sourceContext({raw:[metadata(T+1000)]},record()),null);
  assert.equal(R.sourceContext({raw:[metadata(T-1000,'different','0.00002')]},record()),null);
  assert.equal(R.sourceContext({raw:[]},record()),null);
});
test('context ties use final raw-entry order and source snapshots are isolated from callers',()=>{
  const raw=[metadata(T-1000,'first'),metadata(T-1000,'second')],r=R.sourceContext({raw},record());assert.equal(r.premium,'second');r.raw.openInterest='999';assert.equal(raw[1].response[1][0].openInterest,'200');
});
test('only genuine unfilled recommendations become0R; pending/open/invalid/unknown funding remain unresolved',()=>{
  for(const status of ['pending','open','partial','invalid_plan']){const x=R.normalizeArm({status,openedAt:null,netR:10});assert.equal(x.evaluationNetR,null,status);assert.equal(x.readyForAnalysis,false);}
  const unfilled=R.normalizeArm({status:'unfilled',openedAt:null,netR:null});assert.equal(unfilled.evaluationNetR,0);assert.equal(unfilled.noFill,true);assert.equal(unfilled.readyForAnalysis,true);
  const unknown=R.normalizeArm({status:'closed',openedAt:T-10000,closedAt:T,netR:5,fundingUnknown:1});assert.equal(unknown.evaluationNetR,null);assert.equal(unknown.qualityStatus,'funding_unknown');
  const gap=R.normalizeArm({status:'closed',openedAt:T-10000,closedAt:T,netR:5,quality:['missing_candles']});assert.equal(gap.evaluationNetR,null);
  const closed=R.normalizeArm({status:'closed',openedAt:T-10000,closedAt:T,netR:-.75,fundingUnknown:0});assert.equal(closed.evaluationNetR,-.75);assert.equal(closed.readyForAnalysis,true);
});
test('decision digest and unique recommendation keys reject altered or repeated frozen judgments',()=>{
  const hashes={fixture:'hash'},s=R.createState(hashes),decision={recommendationAt:T,sourcePlan:record().selected.plan,features:{h1:{status:'skip'}}};
  const row={key:R.recommendationKey(decision.sourcePlan),decision,decisionSha256:R.digest(decision)};s.recommendations.push(row);R.validateState(s,hashes);
  const altered=clone(s);altered.recommendations[0].decision.features.h1.status='enter';assert.throws(()=>R.validateState(altered,hashes),/decision/i);
  s.recommendations.push(clone(row));assert.throws(()=>R.validateState(s,hashes),/duplicated/i);
});
test('saved checkpoint checksum and source hashes detect changes while preserving the durable original',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hl-select-provenance-'));
  try{
    const hashes={fixture:'hash'},s=R.createState(hashes),run={id:'test-run',startedAt:T,summary:{revision:0}};
    R.saveRun(dir,s,run);const original=fs.readFileSync(path.join(dir,'state.json'),'utf8'),saved=JSON.parse(original);R.validateState(saved,hashes);
    const changed=clone(saved);changed.lastRunAt=T;assert.throws(()=>R.validateState(changed,hashes),/checksum/i);
    assert.throws(()=>R.validateState(saved,{fixture:'different'}),/Source changed/i);
    assert.equal(fs.readFileSync(path.join(dir,'state.json'),'utf8'),original);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('a repeated canonical key cannot attach a changed quote plan to the original v4 episode',async()=>{
  const scanner=fs.existsSync(path.resolve(__dirname,'../../hl_scanner/v4/core.js'))?path.resolve(__dirname,'../../hl_scanner/v4'):path.resolve(__dirname,'../../v4');
  const C=require(path.join(scanner,'core.js')),E=require('../v4_scheduled/engine.cjs'),source=fs.mkdtempSync(path.join(os.tmpdir(),'hl-select-source-'));
  try{
    const signal={coin:'TEST',side:'L',score:6,asOf:T,closedAt:Math.floor(T/900000)*900000-1,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(T/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:.00001,fundingObservedAt:T-500};
    const book={coin:'TEST',time:T,receivedAt:T,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]},plan=C.buildPlan(signal,book,{},T);assert.equal(plan.valid,true);
    const scan={id:'first-admission',finishedAt:T,selected:{signal,plan}},v4=E.createState();E.register(v4,scan,C);v4.lastRunAt=T+500;v4.revision=1;
    const files={'core.js':path.join(scanner,'core.js'),'selection.js':path.join(scanner,'selection.js'),'candle_cache.js':path.join(scanner,'candle_cache.js'),'engine.cjs':path.join(__dirname,'../v4_scheduled/engine.cjs'),'runner.cjs':path.join(__dirname,'../v4_scheduled/runner.cjs')},hashes={};v4.sourceSha256={};
    for(const [name,file] of Object.entries(files)){const h=R.digest(fs.readFileSync(file));v4.sourceSha256[name]=h;hashes[(name==='engine.cjs'||name==='runner.cjs'?'v4_scheduled/':'v4/')+name]=h;}
    const bad=clone(scan);bad.selected.plan.stop-=.01;
    fs.mkdirSync(path.join(source,'runs/2026-12-08'),{recursive:true});fs.writeFileSync(path.join(source,'state.json'),JSON.stringify(v4));fs.writeFileSync(path.join(source,'runs/2026-12-08/source.json.gz'),zlib.gzipSync(JSON.stringify({id:'source',protocol:E.PROTOCOL,sourceSha256:v4.sourceSha256,scan:bad,raw:[metadata(T-1000)]})));
    const request=async body=>{assert.equal(body.type,'metaAndAssetCtxs','inconsistent source must fail before funding lookup');return {data:metadata(T+1000).response,receivedAt:T+1000};};
    await assert.rejects(R.collect({state:R.createState(hashes),v4Dir:source,engine:E,request,hashes,runId:'new-run',now:()=>T+2000}),/Original v4 plan\/admission time differs/);
  }finally{fs.rmSync(source,{recursive:true,force:true});}
});
