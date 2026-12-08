'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),zlib=require('node:zlib'),{spawnSync}=require('node:child_process');
const R=require('./runner.cjs'),E=require('../v4_scheduled/engine.cjs');
const scanner=fs.existsSync(path.resolve(__dirname,'../../hl_scanner/v4/core.js'))?path.resolve(__dirname,'../../hl_scanner/v4'):path.resolve(__dirname,'../../v4'),C=require(path.join(scanner,'core.js'));
const H=3600000,at=Date.UTC(2026,11,8,6,8),clone=x=>JSON.parse(JSON.stringify(x));
function fixture({time=at,scanId='first-scan'}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'select-source-')),hashes=R.sourceHashes(scanner),v4=E.createState();
  const context={funding:'0.00005',premium:'0.002',openInterest:'120',markPx:'100',oraclePx:'99.9',dayNtlVlm:'2000000'};
  const signal={coin:'TEST',side:'L',score:6,criteria:[],asOf:time-1000,closedAt:Math.floor(time/900000)*900000-1,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(time/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:Number(context.funding),fundingObservedAt:time-900};
  const book={coin:'TEST',time:time-500,receivedAt:time-500,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]},plan=C.buildPlan(signal,book,{},time-500);assert.equal(plan.valid,true,plan.reasons.join(','));
  const record={id:scanId,finishedAt:time,selected:{signal,plan}},episode=E.register(v4,record,C);
  v4.sourceSha256=Object.fromEntries(['core.js','selection.js','candle_cache.js','engine.cjs','runner.cjs'].map(k=>[k,hashes[(['engine.cjs','runner.cjs'].includes(k)?'v4_scheduled/':'v4/')+k]]));v4.revision=1;v4.lastRunAt=time+1000;
  const sourceRun={id:'source-1',protocol:E.PROTOCOL,sourceSha256:v4.sourceSha256,scan:record,raw:[{request:{type:'metaAndAssetCtxs'},receivedAt:time-1000,response:[{universe:[{name:'TEST',szDecimals:2,maxLeverage:10}]},[context]]}]};
  const archive='runs/2026-12-08/source-1.json.gz';fs.mkdirSync(path.dirname(path.join(root,archive)),{recursive:true});fs.writeFileSync(path.join(root,archive),zlib.gzipSync(JSON.stringify(sourceRun)));fs.writeFileSync(path.join(root,'state.json'),JSON.stringify(v4));
  const fundingRows=Array.from({length:720},(_,i)=>({coin:'TEST',time:Math.floor(time/H)*H-(719-i)*H+76,fundingRate:String(i/1e7),premium:String(i/1e6)}));
  const calls=[],now=time+3*60000,request=async body=>{calls.push(clone(body));if(body.type==='metaAndAssetCtxs')return {receivedAt:now,data:[{universe:[{name:'TEST'}]},[{...context,openInterest:'999'}]]};if(body.type==='fundingHistory')return {receivedAt:now,data:fundingRows.filter(r=>r.time>=body.startTime&&r.time<=body.endTime).slice(0,500)};throw Error('Forbidden request');};
  return {root,hashes,v4,sourceRun,archive,episode,record,fundingRows,calls,request,now,state:R.createState(hashes),cleanup(){fs.rmSync(root,{recursive:true,force:true});}};
}
test('funding paginates500+220 with original recommendation cutoff and raw receipt provenance',async()=>{
  const f=fixture();try{const history=await R.fundingWindow(f.request,'TEST',at);assert.equal(history.rows.length,720);assert.equal(history.pages,2);assert.equal(history.observedAt,f.now);assert.equal(f.calls[0].endTime,at-1);assert.ok(f.calls.every(c=>c.startTime>=at-30*24*H));}finally{f.cleanup();}
});
test('complete forward row uses original v4 metadata, immutable720 evidence and exact outcome keys',async()=>{
  const f=fixture();try{
    const run=await R.collect({state:f.state,v4Dir:f.root,engine:E,request:f.request,hashes:f.hashes,runId:'new-1',now:()=>f.now,sourceRef:{commit:'sourcecommit'}});
    const row=f.state.recommendations[0],d=row.decision;
    assert.equal(row.key,f.episode.id);assert.equal(d.scanId,f.record.id);assert.equal(d.primaryEligible,true);assert.equal(d.sourceContext.openInterest,'120');assert.equal(d.features.h3.status,'unknown');assert.notEqual(d.features.h1.status,'unknown');assert.notEqual(d.features.h2.status,'unknown');
    assert.equal(d.features.fundingEvidence.rows,undefined);assert.equal(d.features.fundingEvidence.count,720);assert.equal(run.newRecommendations[0].fullFeatureEvidence.fundingEvidence.rows.length,720);
    assert.equal(f.state.outcomeJoins[row.key].v4RecommendationKey,row.key);assert.equal(f.state.outcomeJoins[row.key].current.evaluationNetR,null);assert.equal(f.state.outcomeJoins[row.key].candidate.evaluationNetR,null);
    assert.equal(f.state.observations[0].assets.TEST.openInterest,'999');assert.equal(f.state.revision,1);assert.equal(f.state.observations.length,1);
  }finally{f.cleanup();}
});
test('H3 uses previously committed runs and excludes current-run OI even if its value contradicts old snapshot',async()=>{
  const f=fixture();try{
    const end=at-1000;
    f.state.observations=Array.from({length:96},(_,i)=>({runId:'prior-'+i,receivedAt:end-24*H+i*900000,assets:{TEST:{openInterest:'100'}},rawSha256:'source'}));
    await R.collect({state:f.state,v4Dir:f.root,engine:E,request:f.request,hashes:f.hashes,runId:'new-1',now:()=>f.now});
    const h=f.state.recommendations[0].decision.features.h3;assert.equal(h.status,'enter');assert.equal(h.currentOI,120);assert.ok(Math.abs(h.change24h-.2)<1e-9);assert.equal(h.sourceObservations,undefined);
  }finally{f.cleanup();}
});
test('restore preserves fixed decisions, processed source cursor and old v4 input bytes',async()=>{
  const f=fixture();try{
    const before=fs.readFileSync(path.join(f.root,'state.json')),run=await R.collect({state:f.state,v4Dir:f.root,engine:E,request:f.request,hashes:f.hashes,runId:'new-1',now:()=>f.now});
    const output=path.join(f.root,'separate-selection');fs.mkdirSync(output);R.saveRun(output,f.state,run);
    const loaded=JSON.parse(fs.readFileSync(path.join(output,'state.json')));R.validateState(loaded,f.hashes);const decision=loaded.recommendations[0].decisionSha256;
    const later=await R.collect({state:loaded,v4Dir:f.root,engine:E,request:f.request,hashes:f.hashes,runId:'new-2',now:()=>f.now+60000});
    assert.equal(loaded.revision,2);assert.equal(later.newRecommendations.length,0);assert.equal(loaded.recommendations[0].decisionSha256,decision);assert.deepEqual(fs.readFileSync(path.join(f.root,'state.json')),before);
    assert.throws(()=>R.validateState({...loaded,sourceHashes:{changed:'yes'}},f.hashes),/Source changed/);
  }finally{f.cleanup();}
});
test('before activation source recommendation is reference only with no historical funding query',async()=>{
  const f=fixture({time:Date.parse(R.PROTOCOL.activatedAt)-H});try{
    await R.collect({state:f.state,v4Dir:f.root,engine:E,request:f.request,hashes:f.hashes,runId:'reference',now:()=>at});
    const d=f.state.recommendations[0].decision;assert.equal(d.primaryEligible,false);for(const h of ['h1','h2','h3'])assert.equal(d.features[h].status,'unknown');assert.equal(f.calls.filter(c=>c.type==='fundingHistory').length,0);
  }finally{f.cleanup();}
});
test('source code hashes, immutable source archive and original plan admissions are enforced',async()=>{
  for(const mode of ['missing-hashes','archive-hashes','plan']){const f=fixture();try{
    if(mode==='missing-hashes'){delete f.v4.sourceSha256;fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(f.v4));}
    else{if(mode==='archive-hashes')f.sourceRun.sourceSha256={};else f.sourceRun.scan.selected.plan.stop=1;fs.writeFileSync(path.join(f.root,f.archive),zlib.gzipSync(JSON.stringify(f.sourceRun)));}
    await assert.rejects(R.collect({state:f.state,v4Dir:f.root,engine:E,request:f.request,hashes:f.hashes,runId:'fail',now:()=>f.now}),/hash|plan|admission/);
  }finally{f.cleanup();}}
});
test('funding API failure freezes unknown decisions and preserves error evidence',async()=>{
  const f=fixture();try{
    const request=async b=>{if(b.type==='fundingHistory')throw Error('offline');return f.request(b);};
    const run=await R.collect({state:f.state,v4Dir:f.root,engine:E,request,hashes:f.hashes,runId:'network-error',now:()=>f.now});
    const d=f.state.recommendations[0].decision;assert.equal(d.features.h1.status,'unknown');assert.equal(d.features.h2.status,'unknown');assert.equal(run.errors[0].stage,'funding_history');
  }finally{f.cleanup();}
});
test('public client permits only public context and funding, never account/order API or credentials',async()=>{
  const calls=[],log=[],request=R.publicClient(log,{now:()=>at,fetchFn:async(url,options)=>{calls.push({url,options});return {ok:true,status:200,json:async()=>[]};}});
  for(const type of ['order','userFunding','clearinghouseState','l2Book'])await assert.rejects(request({type}),/Only public/);
  await request({type:'metaAndAssetCtxs'});assert.equal(calls.length,1);assert.equal(calls[0].options.credentials,'omit');assert.deepEqual(Object.keys(calls[0].options.headers),['Content-Type']);assert.equal(log[0].receivedAt,at);
});
test('existing checkpoint without checksum fails before network and cannot overwrite durable source',()=>{
  const f=fixture(),out=fs.mkdtempSync(path.join(os.tmpdir(),'select-checkpoint-'));try{
    const file=path.join(out,'state.json'),original=JSON.stringify(f.state);fs.writeFileSync(file,original);
    const r=spawnSync(process.execPath,[path.join(__dirname,'runner.cjs'),'--scanner-dir',scanner,'--v4-data-dir',f.root,'--data-dir',out,'--run-id','bad'],{encoding:'utf8'});
    assert.notEqual(r.status,0);assert.match(r.stderr,/checksum missing/);assert.equal(fs.readFileSync(file,'utf8'),original);
  }finally{f.cleanup();fs.rmSync(out,{recursive:true,force:true});}
});
