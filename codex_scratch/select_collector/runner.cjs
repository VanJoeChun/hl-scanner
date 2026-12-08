'use strict';
// Observe immutable v4 recommendations. Public market-data requests only; never re-execute v4.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const F=require('./features.cjs'),PROTOCOL=require('./PROTOCOL_SELECT_001.json');
const API='https://api.hyperliquid.xyz/info',HOUR=3600000,DAY=24*HOUR;
const clone=x=>JSON.parse(JSON.stringify(x));
function stable(x){return JSON.stringify(canonical(x));}
function canonical(x){if(Array.isArray(x))return x.map(canonical);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));return x;}
const digest=x=>crypto.createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:stable(x)).digest('hex');
const numeric=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x));
const assert=(ok,message)=>{if(!ok)throw Error(message);};
function argumentsOf(argv){
  const allowed=['--scanner-dir','--v4-data-dir','--data-dir','--run-id'];const a={};
  assert(argv.length%2===0,'Expected option/value pairs');
  for(let i=0;i<argv.length;i+=2){assert(allowed.includes(argv[i])&&argv[i+1],'Unknown/missing option');a[argv[i].slice(2)]=argv[i+1];}
  assert(a['data-dir']&&a['v4-data-dir'],'--data-dir and --v4-data-dir required');return a;
}
function sourceHashes(scanner){
  const protectedRoot=path.resolve(__dirname,'../v4_scheduled'),files={
    'select/runner.cjs':__filename,'select/features.cjs':path.join(__dirname,'features.cjs'),
    'select/protocol.json':path.join(__dirname,'PROTOCOL_SELECT_001.json'),'select/prereg.md':path.join(__dirname,'PREREG_SELECT_001.md'),
    'v4/core.js':path.join(scanner,'core.js'),'v4/selection.js':path.join(scanner,'selection.js'),'v4/candle_cache.js':path.join(scanner,'candle_cache.js'),
    'v4_scheduled/engine.cjs':path.join(protectedRoot,'engine.cjs'),'v4_scheduled/runner.cjs':path.join(protectedRoot,'runner.cjs')};
  const out=Object.fromEntries(Object.entries(files).map(([key,file])=>[key,digest(fs.readFileSync(file))]));
  assert(out['select/prereg.md']===PROTOCOL.preregSha256,'Preregistration hash mismatch; do not edit 001');return out;
}
function createState(hashes){return {schema:'hl-selection-checkpoint-v1',protocol:clone(PROTOCOL),sourceHashes:clone(hashes),revision:0,lastRunAt:null,processedArchives:{},observations:[],recommendations:[],outcomeJoins:{},runs:[]};}
function validateState(s,hashes){
  assert(s?.schema==='hl-selection-checkpoint-v1'&&stable(s.protocol)===stable(PROTOCOL),'Unknown selection checkpoint/protocol');
  assert(stable(s.sourceHashes)===stable(hashes),'Source changed; preserve checkpoint and use a new protocol/data branch');
  assert(Number.isSafeInteger(s.revision)&&s.revision>=0&&Array.isArray(s.observations)&&Array.isArray(s.recommendations)&&Array.isArray(s.runs)&&s.processedArchives&&s.outcomeJoins,'Invalid checkpoint collections');
  const keys=new Set();for(const r of s.recommendations){assert(typeof r.key==='string'&&!keys.has(r.key)&&r.decisionSha256===digest(r.decision),'Recommendation decision changed/duplicated');keys.add(r.key);assert(r.key===recommendationKey(r.decision.sourcePlan)&&Number.isSafeInteger(r.decision.recommendationAt),'Recommendation key/time mismatch');}
  const ids=new Set();for(const o of s.observations){assert(typeof o.runId==='string'&&!ids.has(o.runId)&&Number.isSafeInteger(o.receivedAt)&&o.assets&&typeof o.assets==='object','Invalid/repeated OI observation');ids.add(o.runId);}
  for(const [key,join] of Object.entries(s.outcomeJoins))assert(keys.has(key)&&join.v4RecommendationKey===key&&join.sourceProtocolId===PROTOCOL.sourceProtocolId,'Outcome join mismatch');
  if(s.checksum){const copy={...s};delete copy.checksum;assert(s.checksum===digest(copy),'Checkpoint checksum mismatch');}return s;
}
function recommendationKey(plan){assert(plan&&typeof plan.coin==='string'&&['L','S'].includes(plan.side)&&Number.isSafeInteger(plan.signal?.closedAt),'Invalid source recommendation');return [plan.coin,plan.side,plan.signal.closedAt].join('|');}
function sourceContext(run,record){
  const p=record.selected.plan,s=p.signal,possible=[];
  if(!Number.isSafeInteger(p.book?.receivedAt)||!Number.isSafeInteger(s.fundingObservedAt)||!Number.isSafeInteger(record.finishedAt))return null;
  for(let index=0;index<(run.raw||[]).length;index++){
    const raw=run.raw[index];if(raw.request?.type!=='metaAndAssetCtxs'||!Array.isArray(raw.response)||!Array.isArray(raw.response[0]?.universe)||!Array.isArray(raw.response[1]))continue;
    if(!Number.isSafeInteger(raw.receivedAt)||raw.receivedAt>record.finishedAt||raw.receivedAt>p.book.receivedAt||numeric(s.fundingObservedAt)&&raw.receivedAt>Number(s.fundingObservedAt))continue;
    const assetIndex=raw.response[0].universe.findIndex(a=>a.name===p.coin),ctx=raw.response[1][assetIndex];
    if(assetIndex<0||!ctx||!numeric(ctx.funding)||Number(ctx.funding)!==s.funding)continue;
    possible.push({receivedAt:raw.receivedAt,rawEntryIndex:index,assetIndex,asset:clone(raw.response[0].universe[assetIndex]),raw:clone(ctx),funding:ctx.funding,premium:ctx.premium??null,openInterest:ctx.openInterest??null,markPx:ctx.markPx??null,oraclePx:ctx.oraclePx??null,dayNtlVlm:ctx.dayNtlVlm??null,fundingObservedAt:s.fundingObservedAt??null});
  }
  possible.sort((a,b)=>b.receivedAt-a.receivedAt||b.rawEntryIndex-a.rawEntryIndex);return possible[0]||null;
}
function archivesUnder(root){
  const out=[],base=path.join(root,'runs');if(!fs.existsSync(base))return out;
  for(const date of fs.readdirSync(base).sort())if(/^\d{4}-\d{2}-\d{2}$/.test(date)&&fs.lstatSync(path.join(base,date)).isDirectory())for(const file of fs.readdirSync(path.join(base,date)).sort())if(/^[A-Za-z0-9._-]+\.json\.gz$/.test(file)&&fs.lstatSync(path.join(base,date,file)).isFile())out.push(path.posix.join('runs',date,file));
  return out;
}
function readV4(root,hashes,engine){
  const bytes=fs.readFileSync(path.join(root,'state.json')),state=JSON.parse(bytes);engine.validateState(state);
  assert(state.protocol?.id===PROTOCOL.sourceProtocolId,'Different v4 result protocol');
  const expectedKeys=['candle_cache.js','core.js','engine.cjs','runner.cjs','selection.js'];
  assert(stable(Object.keys(state.sourceSha256||{}).sort())===stable(expectedKeys),'Missing/extra v4 source hash keys');
  for(const [key,value] of Object.entries(state.sourceSha256)){
    const expected=['core.js','selection.js','candle_cache.js'].includes(key)?hashes['v4/'+key]:hashes['v4_scheduled/'+key];
    assert(value===expected,'v4 checkpoint/source hash mismatch: '+key);
  }
  return {state,hash:digest(bytes),archivePaths:archivesUnder(root)};
}
function contextObservation(raw,receivedAt,runId){
  assert(Number.isSafeInteger(receivedAt)&&Array.isArray(raw)&&Array.isArray(raw[0]?.universe)&&Array.isArray(raw[1]),'Invalid OI market snapshot');
  const assets={};raw[0].universe.forEach((asset,i)=>{if(!asset.isDelisted&&typeof asset.name==='string')assets[asset.name]={openInterest:raw[1][i]?.openInterest??null};});
  return {runId,receivedAt,assets,rawSha256:digest(raw),source:'public_metaAndAssetCtxs'};
}
function historyFor(state,coin){return state.observations.map(o=>({runId:o.runId,receivedAt:o.receivedAt,coin,openInterest:o.assets[coin]?.openInterest??null,rawSha256:o.rawSha256}));}
async function fundingWindow(request,coin,at){
  const start=at-30*DAY,end=at-1;let cursor=start,rows=[],pages=0,observedAt=null;
  while(cursor<=end){
    assert(++pages<=8,'Funding pagination exceeded eight pages');
    const response=await request({type:'fundingHistory',coin,startTime:cursor,endTime:end});observedAt=response.receivedAt;
    assert(Number.isSafeInteger(observedAt),'Missing funding receipt provenance');assert(Array.isArray(response.data),'Invalid public funding history response');
    rows.push(...clone(response.data));if(!response.data.length)break;
    const times=response.data.filter(r=>numeric(r.time)&&Number.isSafeInteger(Number(r.time))&&Number(r.time)>=cursor&&Number(r.time)<=end).map(r=>Number(r.time));
    assert(times.length,'Funding pagination did not advance within requested range');const next=Math.max(...times)+1;assert(next>cursor,'Funding cursor did not advance');cursor=next;
    if(response.data.length<500)break;
  }
  return {rows,observedAt,pages,query:{coin,startTime:start,endTime:end}};
}
function compactFeatures(value){
  const out=clone(value);if(out.fundingEvidence?.rows){out.fundingEvidence.rowsSha256=digest(out.fundingEvidence.rows);delete out.fundingEvidence.rows;}
  if(out.h3?.sourceObservations){out.h3.sourceObservationsSha256=digest(out.h3.sourceObservations);out.h3.sourceObservationCount=out.h3.sourceObservations.length;delete out.h3.sourceObservations;}return out;
}
const unknownFeatures=reason=>Object.fromEntries(['h1','h2','h3'].map(k=>[k,{status:'unknown',label:'판단불가',reason}]));
function normalizeArm(arm){
  const noFill=arm.status==='unfilled'&&!arm.openedAt,closed=arm.status==='closed'&&Number.isFinite(arm.closedAt),unknownFunding=arm.fundingUnknown>0;
  const validClosed=closed&&!unknownFunding&&Number.isFinite(arm.netR)&&!arm.quality?.includes('missing_candles');
  return {...clone(arm),evaluationNetR:noFill?0:validClosed?arm.netR:null,noFill,readyForAnalysis:noFill||validClosed,qualityStatus:noFill?'no_entry':validClosed?'provisional_candle_model':unknownFunding?'funding_unknown':arm.status};
}
function joinOutcomes(state,v4,engine,sourceRef,at){
  const results=new Map(engine.results(v4).map(r=>[r.id,r]));let updates=0;
  for(const row of state.recommendations){
    const r=results.get(row.key);if(!r)continue;
    const episode=v4.episodes.find(e=>e.id===row.key);
    assert(r.scanId===row.decision.scanId&&stable(episode.arms.current.plan)===stable(row.decision.sourcePlan)&&stable(episode.arms.candidate.plan)===stable(row.decision.candidatePlan),'Linked v4 admission/plan changed');
    const payload={sourceProtocolId:PROTOCOL.sourceProtocolId,v4RecommendationKey:row.key,scanId:r.scanId,current:normalizeArm(r.current),candidate:normalizeArm(r.candidate)};
    const sha=digest(payload),old=state.outcomeJoins[row.key];if(old?.payloadSha256===sha)continue;
    state.outcomeJoins[row.key]={...payload,payloadSha256:sha,observedAt:at,sourceRef:clone(sourceRef),previousPayloadSha256:old?.payloadSha256||null};updates++;
  }return updates;
}
async function collect({state,v4Dir,engine,request,hashes,runId,now=Date.now,sourceRef=null}){
  validateState(state,hashes);assert(!state.runs.some(r=>r.id===runId),'Run ID already committed');
  const startedAt=now(),run={schema:1,id:runId,protocol:clone(PROTOCOL),startedAt,previousRunAt:state.lastRunAt,sourceHashes:clone(hashes),raw:[],newRecommendations:[],errors:[],sourceArchives:[],warnings:[]};
  const v4=readV4(v4Dir,hashes,engine);run.v4Source={...sourceRef,stateSha256:v4.hash,revision:v4.state.revision,lastRunAt:v4.state.lastRunAt};
  assert(Number.isSafeInteger(v4.state.lastRunAt)&&v4.state.lastRunAt<=startedAt,'Future/invalid v4 source checkpoint');
  assert(state.lastRunAt===null||state.lastRunAt<=startedAt,'Selection clock moved backward');
  for(const relative of Object.keys(state.processedArchives))assert(v4.archivePaths.includes(relative),'Previously ingested v4 archive disappeared: '+relative);
  run.v4Source.ageMs=startedAt-v4.state.lastRunAt;if(run.v4Source.ageMs>30*60000)run.warnings.push('v4_source_stale_no_recommendations_invented');
  // Hold this aside until every decision has consumed only previously committed OI runs.
  let pendingObservation=null;
  try{const r=await request({type:'metaAndAssetCtxs'});pendingObservation=contextObservation(r.data,r.receivedAt,runId);run.oiSnapshotSha256=pendingObservation.rawSha256;}catch(e){run.errors.push({stage:'oi_snapshot',error:e.message});}
  const remaining=v4.archivePaths.filter(p=>!state.processedArchives[p]);run.backlogBefore=remaining.length;
  for(const relative of remaining.slice(0,PROTOCOL.maxSourceArchivesPerRun)){
    const bytes=fs.readFileSync(path.join(v4Dir,relative)),sha=digest(bytes),sourceRun=JSON.parse(zlib.gunzipSync(bytes,{maxOutputLength:100*1024*1024})),record=sourceRun.scan;
    assert(sourceRun.protocol?.id===PROTOCOL.sourceProtocolId,'Archive source protocol mismatch');
    assert(stable(sourceRun.sourceSha256)===stable(v4.state.sourceSha256),'Archive/checkpoint source hashes differ');
    run.sourceArchives.push({path:relative,sha256:sha,id:sourceRun.id});
    if(record?.selected){
      const p=record.selected.plan,key=recommendationKey(p),existing=state.recommendations.find(r=>r.key===key);
      if(!existing){
        assert(Number.isSafeInteger(record.finishedAt)&&record.finishedAt<=startedAt,'Future/invalid source recommendation');
        const episode=v4.state.episodes.find(e=>e.id===key);assert(episode,'Source recommendation has no v4 outcome episode');
        // v4's original first admission owns this key; repeated scans never create another episode.
        if(episode.scanId!==record.id){run.warnings.push('duplicate_source_scan_preserved_in_original_archive:'+record.id);state.processedArchives[relative]=sha;continue;}
        assert(stable(episode.arms.current.plan)===stable(p)&&episode.receivedAt===record.finishedAt,'Original v4 plan/admission time differs from linked episode');
        const current=sourceContext(sourceRun,record),primary=record.finishedAt>=Date.parse(PROTOCOL.activatedAt);
        let fullFeatures,historyEvidence=null;
        if(primary){
          try{historyEvidence=await fundingWindow(request,p.coin,record.finishedAt);}catch(e){run.errors.push({stage:'funding_history',key,error:e.message});}
          fullFeatures=F.decide({coin:p.coin,side:p.side,recommendationAt:record.finishedAt,currentRunId:runId,current:current||{},fundingRows:historyEvidence?.rows||[],fundingObservedAt:historyEvidence?.observedAt??null,history:historyFor(state,p.coin)});
        }else fullFeatures=unknownFeatures('pre_protocol_reference_only');
        const decision={protocolId:PROTOCOL.id,preregSha256:PROTOCOL.preregSha256,sourceHashes:clone(hashes),recommendationAt:record.finishedAt,recordedAt:now(),primaryEligible:primary,cohort:primary?'post_activation':'pre_activation_reference',scanId:record.id,coin:p.coin,side:p.side,inputClosedTimes:clone(p.signal.closedTimes||{}),sourcePlan:clone(p),candidatePlan:clone(episode.arms.candidate.plan),sourceContext:current,sourceArchive:{...run.v4Source,path:relative,sha256:sha,runId:sourceRun.id},features:compactFeatures(fullFeatures),historyQuery:historyEvidence?{...historyEvidence.query,pages:historyEvidence.pages,receivedAt:historyEvidence.observedAt,retrievedAfterRecommendation:historyEvidence.observedAt>record.finishedAt}:null,evidenceArchive:path.posix.join('runs',new Date(startedAt).toISOString().slice(0,10),runId+'.json.gz')};
        const row={key,decision,decisionSha256:digest(decision)};state.recommendations.push(row);run.newRecommendations.push({...clone(row),fullFeatureEvidence:fullFeatures});
      }
    }
    state.processedArchives[relative]=sha;
  }
  // A processed archive cannot silently be replaced by later corrections under its old path.
  for(const relative of v4.archivePaths.filter(p=>state.processedArchives[p]))assert(digest(fs.readFileSync(path.join(v4Dir,relative)))===state.processedArchives[relative],'Immutable source archive changed: '+relative);
  run.outcomeUpdates=joinOutcomes(state,v4.state,engine,run.v4Source,now());
  if(pendingObservation)state.observations.push(pendingObservation);
  // Preserve 72h of prior-run OI observations; longer outages remain unknown, never synthesized.
  state.observations=state.observations.filter(o=>o.receivedAt>=startedAt-72*HOUR);
  state.lastRunAt=now();state.revision++;state.runs.push({id:runId,startedAt,finishedAt:state.lastRunAt});
  run.finishedAt=state.lastRunAt;run.revision=state.revision;run.backlogAfter=remaining.length-run.sourceArchives.length;run.summary=summary(state,run);delete state.checksum;validateState(state,hashes);return run;
}
function summary(state,run){return {protocolId:PROTOCOL.id,runId:run.id,updatedAt:run.finishedAt,revision:state.revision,primaryRecommendations:state.recommendations.filter(r=>r.decision.primaryEligible).length,referenceRecommendations:state.recommendations.filter(r=>!r.decision.primaryEligible).length,oiRuns:state.observations.length,processedArchives:Object.keys(state.processedArchives).length,backlog:run.backlogAfter,v4Source:run.v4Source,errors:run.errors,warnings:run.warnings,recommendations:state.recommendations.map(r=>({...r,outcome:state.outcomeJoins[r.key]||null}))};}
function publicClient(rawLog,{fetchFn=fetch,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const budget=[];
  return async function request(body){
    assert(['metaAndAssetCtxs','fundingHistory'].includes(body.type),'Only public selection-observation requests allowed');
    if(body.type==='fundingHistory')assert(typeof body.coin==='string'&&Number.isSafeInteger(body.startTime)&&Number.isSafeInteger(body.endTime)&&body.endTime>=body.startTime,'Invalid funding range');
    for(let attempt=0;attempt<3;attempt++){
      while(true){const t=now();while(budget.length&&t-budget[0]>=60050)budget.shift();if(budget.length*20+20<=400){budget.push(t);break;}await sleep(500);}
      const row={request:clone(body),sentAt:now()};rawLog.push(row);
      try{const r=await fetchFn(API,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});row.httpStatus=r.status;assert(r.ok,'Public market data HTTP '+r.status);row.response=await r.json();row.receivedAt=now();return {data:clone(row.response),receivedAt:row.receivedAt};}
      catch(e){row.error=e.message;if(attempt===2)throw e;await sleep((attempt+1)*1000);}
    }
  };
}
function saveRun(dir,state,run){
  const relative=path.posix.join('runs',new Date(run.startedAt).toISOString().slice(0,10),run.id+'.json.gz'),archive=path.join(dir,relative);fs.mkdirSync(path.dirname(archive),{recursive:true});
  fs.writeFileSync(archive,zlib.gzipSync(JSON.stringify(run)),{flag:'wx'});
  const copy=clone(state);delete copy.checksum;copy.checksum=digest(copy);
  const atomic=(name,value)=>{const target=path.join(dir,name),temp=target+'.tmp-'+process.pid;fs.writeFileSync(temp,JSON.stringify(value),{flag:'wx'});fs.renameSync(temp,target);};
  atomic('state.json',copy);atomic('latest.json',run.summary);fs.writeFileSync(path.join(dir,'backup.json.gz'),zlib.gzipSync(JSON.stringify({state:copy,latest:run.summary})));return relative;
}
async function main(argv){
  const a=argumentsOf(argv),scanner=path.resolve(a['scanner-dir']||'hl_scanner/v4'),v4Dir=path.resolve(a['v4-data-dir']),dir=path.resolve(a['data-dir']),runId=a['run-id']||new Date().toISOString().replace(/[:.]/g,'-');
  assert(dir!==v4Dir&&!dir.startsWith(v4Dir+path.sep),'Selection output must not be inside the protected v4 data directory');
  for(const protectedRoot of [scanner,path.resolve(__dirname,'../v4_scheduled')])assert(dir!==protectedRoot&&!dir.startsWith(protectedRoot+path.sep),'Selection output must not be inside protected v4 source');
  assert(/^[A-Za-z0-9._-]{1,120}$/.test(runId),'Unsafe run ID');fs.mkdirSync(dir,{recursive:true});const lock=path.join(dir,'collector.lock'),fd=fs.openSync(lock,'wx');
  try{
    const hashes=sourceHashes(scanner),engine=require('../v4_scheduled/engine.cjs'),checkpoint=path.join(dir,'state.json'),exists=fs.existsSync(checkpoint),state=exists?JSON.parse(fs.readFileSync(checkpoint,'utf8')):createState(hashes);
    if(exists)assert(typeof state.checksum==='string'&&/^[0-9a-f]{64}$/.test(state.checksum),'Existing checkpoint checksum missing');validateState(state,hashes);
    const raw=[],request=publicClient(raw),run=await collect({state,v4Dir,engine,request,hashes,runId,sourceRef:{branch:PROTOCOL.sourceDataBranch,commit:process.env.SELECT_V4_SOURCE_COMMIT||null}});run.raw=raw;
    const archive=saveRun(dir,state,run);console.log(JSON.stringify({runId,revision:state.revision,primary:run.summary.primaryRecommendations,reference:run.summary.referenceRecommendations,oiRuns:state.observations.length,errors:run.errors,warnings:run.warnings,archive}));
    if(run.errors.length)process.exitCode=1;
  }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={PROTOCOL,stable,digest,argumentsOf,sourceHashes,createState,validateState,recommendationKey,sourceContext,contextObservation,historyFor,fundingWindow,normalizeArm,joinOutcomes,collect,saveRun,publicClient,main};
