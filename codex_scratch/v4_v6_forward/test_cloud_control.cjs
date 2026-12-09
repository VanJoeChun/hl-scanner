'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const C=require('./cloud_control.cjs'),MIN=60000,NOW=Date.UTC(2026,11,9,6,30),REPO='/repos/VanJoeChun/hl-scanner';
const clone=x=>JSON.parse(JSON.stringify(x));
function harness({sourceAge=MIN,selectionAge=MIN,sourceBusy=false,selectionBusy=false,dispatchError=null}={}){
 let now=NOW;const calls=[],saved=[],runs={source:[],selection:[]},data={source:{updatedAt:NOW-sourceAge,runId:'10-1',errors:[]},selection:{updatedAt:NOW-selectionAge,runId:'20-1',errors:[],v4Source:{lastRunAt:NOW-sourceAge}}};
 const successful=(id,age)=>({id,status:'completed',conclusion:'success',created_at:new Date(NOW-age).toISOString(),updated_at:new Date(NOW-age+1000).toISOString()});
 runs.source=[successful(10,sourceAge)];runs.selection=[successful(20,selectionAge)];
 if(sourceBusy)runs.source.unshift({id:11,status:'in_progress',created_at:new Date(now-MIN).toISOString()});
 if(selectionBusy)runs.selection.unshift({id:21,status:'queued',created_at:new Date(now-MIN).toISOString()});
 const client={now:()=>now,async listRuns(w){calls.push(['list',w]);return clone(runs[w===C.PHASES.source.workflow?'source':'selection']);},async readLatest(b){calls.push(['latest',b]);return clone(data[b===C.PHASES.source.branch?'source':'selection']);},async dispatch(w,o){const phase=w===C.PHASES.source.workflow?'source':'selection';assert.ok(saved.length&&saved.at(-1).pending[phase],'intent must be persisted before POST');calls.push(['dispatch',w,o]);if(dispatchError)throw dispatchError;return {id:null};}};
 return {client,calls,saved,runs,data,advance:ms=>now+=ms,now:()=>now,persist:async c=>saved.push(clone(c)),post:()=>calls.filter(x=>x[0]==='dispatch'),tick:s=>C.watchdogTick(s,client,{now,persist:async c=>saved.push(clone(c))})};
}

test('only fixed repository actions and the two data branches are readable or dispatchable',async()=>{
 for(const p of Object.values(C.PHASES)){
  assert.equal(C.allowed('POST',REPO+'/actions/workflows/'+p.workflow+'/dispatches'),true);
  assert.equal(C.allowed('GET',REPO+'/contents/latest.json?ref='+p.branch),true);
 }
 for(const [m,p] of [['POST','/repos/other/repo/actions/workflows/hl-v4-observe.yml/dispatches'],['DELETE',REPO+'/actions/runs/1'],['GET',REPO+'/contents/telegram.json'],['POST','https://api.hyperliquid.xyz/exchange'],['GET',REPO+'/contents/latest.json?ref=main']])assert.equal(C.allowed(m,p),false);
 const requests=[],client=C.createClient({token:'TEST_SECRET',fetchFn:async(u,o)=>{requests.push({u,o});return {ok:true,status:204,text:async()=>''};}});
 await client.dispatch(C.PHASES.source.workflow);
 assert.equal(requests[0].u,'https://api.github.com'+REPO+'/actions/workflows/hl-v4-observe.yml/dispatches');
 assert.deepEqual(JSON.parse(requests[0].o.body),{ref:'main'});
 await assert.rejects(client.dispatch('other.yml'),/workflow_not_allowed/);
 await assert.rejects(client.readLatest('main'),/branch_not_allowed/);
 await assert.rejects(client.dispatch(C.PHASES.source.workflow,{inputs:{unexpected:'x'}}),/existing_workflow_inputs_forbidden/);
 assert.equal(requests.length,1);
});

test('input bounds keep smoke/prod isolated and errors never disclose a token or response body',async()=>{
 assert.deepEqual(C.inputs(),{duration_minutes:'315',continue_chain:'true',data_branch:'hl-v4-v6-forward-data-001'});
 assert.deepEqual(C.inputs({minutes:2,continueChain:false,dataBranch:C.DATA_BRANCHES[0]}),{duration_minutes:'2',continue_chain:'false',data_branch:C.DATA_BRANCHES[0]});
 assert.equal(C.DATA_BRANCHES[1],'hl-v4-v6-forward-data-001','production default index must remain stable');
 for(const dataBranch of ['hl-v4-v6-forward-smoke-002','hl-v4-v6-forward-smoke-003','hl-v4-v6-forward-smoke-004'])assert.equal(C.inputs({dataBranch}).data_branch,dataBranch);
 for(const value of [0,1,331,2.5,NaN])assert.throws(()=>C.inputs({minutes:value}),/duration_minutes/);
 assert.throws(()=>C.inputs({continueChain:'true'}),/continue_chain/);for(const dataBranch of ['hl-v4-candle-data-001','hl-select-data-001','main'])assert.throws(()=>C.inputs({dataBranch}),/data_branch/);
 assert.throws(()=>C.createClient({token:''}),/ephemeral_github_token_missing/);
 for(const fetchFn of [async()=>{throw Error('TEST_SECRET network');},async()=>({ok:false,status:403,text:async()=>'TEST_SECRET response'}),async()=>({ok:true,status:200,text:async()=>'TEST_SECRET invalid json'})]){
  const c=C.createClient({token:'TEST_SECRET',fetchFn});await assert.rejects(c.listRuns(C.SELF),e=>e.safeForLog===true&&!e.message.includes('TEST_SECRET'));
 }
});

test('busy v4 does not suppress an overdue T1 heartbeat, and fresh runs need no POST',async()=>{
 const fresh=harness();const f=await fresh.tick(C.createControl(NOW));assert.equal(f.health.sourceFresh,true);assert.equal(fresh.post().length,0);
 const h=harness({sourceAge:8*MIN,selectionAge:6*MIN,sourceBusy:true});const r=await h.tick(C.createControl(NOW));
 assert.deepEqual(h.post().map(x=>x[1]),[C.PHASES.selection.workflow]);assert.ok(r.control.pending.selection);assert.equal(r.control.pending.source,null);
 assert.equal(r.health.selectionFresh,true);assert.ok(r.events.some(x=>x.type==='watchdog_existing_run'&&x.phase==='source'));
});

test('lost dispatch response is durably remembered and run visibility prevents duplicate calls',async()=>{
 const h=harness({selectionAge:6*MIN,dispatchError:Error('lost response')});let r=await h.tick(C.createControl(NOW));
 assert.equal(h.post().length,1);assert.equal(r.control.pending.selection.uncertain,true);assert.ok(h.saved.some(x=>x.pending.selection));
 h.advance(2*MIN);r=await h.tick(r.control);assert.equal(h.post().length,1);
 h.runs.selection.unshift({id:22,status:'in_progress',created_at:new Date(NOW+100).toISOString()});h.advance(MIN);r=await h.tick(r.control);assert.equal(h.post().length,1);assert.ok(r.events.some(x=>x.type==='watchdog_dispatch_observed'));
 h.runs.selection[0]={id:22,status:'completed',conclusion:'success',created_at:new Date(NOW+100).toISOString(),updated_at:new Date(h.now()).toISOString()};h.data.selection={updatedAt:h.now(),runId:'22-1',errors:[]};h.advance(1000);r=await h.tick(r.control);
 assert.equal(r.control.pending.selection,null);assert.ok(r.events.some(x=>x.type==='watchdog_dispatch_finished'));assert.equal(h.post().length,1);
});

test('uncertain invisible v4 POST receives at most two attempts per 15m slot',async()=>{
 const h=harness({sourceAge:16*MIN,selectionBusy:true,dispatchError:Error('lost')});let r=await h.tick(C.createControl(NOW));
 h.advance(4*MIN);r=await h.tick(r.control);assert.equal(h.post().length,1);assert.equal(r.control.pending.source,null);
 h.advance(MIN);r=await h.tick(r.control);assert.equal(h.post().length,2);assert.equal(r.control.pending.source.attempt,2);
 h.advance(4*MIN);r=await h.tick(r.control);h.advance(2*MIN);r=await h.tick(r.control);assert.equal(h.post().length,2);assert.ok(r.events.some(x=>x.type==='watchdog_retry_limit'));
});

test('permission rejection waits for the next slot, and preflight native activity blocks duplicates',async()=>{
 const e=Object.assign(Error('forbidden'),{status:403}),h=harness({selectionAge:6*MIN,dispatchError:e});let r=await h.tick(C.createControl(NOW));assert.equal(r.control.pending.selection,null);
 h.advance(MIN);r=await h.tick(r.control);assert.equal(h.post().length,1);assert.equal(r.control.nextRetryAt.selection,(Math.floor(NOW/(5*MIN))+1)*5*MIN);
 const race=harness({selectionAge:6*MIN}),original=race.client.listRuns;let n=0;
 race.client.listRuns=async w=>{const a=await original(w);if(w===C.PHASES.selection.workflow&&++n===2)a.unshift({id:99,status:'queued',created_at:new Date(NOW).toISOString()});return a;};
 await race.tick(C.createControl(NOW));assert.equal(race.post().length,0);
});

test('three successful T1 heartbeats use three 5m slots while v4 remains busy',async()=>{
 const h=harness({sourceAge:8*MIN,selectionAge:6*MIN,sourceBusy:true});let state=C.createControl(NOW);
 const sourceKey='source|'+Math.floor(NOW/C.PHASES.source.cadenceMs);state.attempts[sourceKey]=2;
 for(let i=0;i<3;i++){
  let r=await h.tick(state);assert.equal(h.post().length,i+1);assert.equal(h.post().at(-1)[1],C.PHASES.selection.workflow);
  assert.equal(r.control.pending.selection.attempt,1);assert.equal(r.control.attempts[sourceKey],2,'selection cleanup must retain source-slot retry count');
  const id=30+i,createdAt=h.now();h.advance(1000);
  h.runs.selection.unshift({id,status:'completed',conclusion:'success',created_at:new Date(createdAt).toISOString(),updated_at:new Date(h.now()).toISOString()});
  h.data.selection={updatedAt:h.now(),runId:id+'-1',errors:[]};r=await h.tick(r.control);
  assert.equal(r.control.pending.selection,null);assert.equal(r.health.selectionFresh,true);assert.equal(h.post().length,i+1);
  state=r.control;if(i<2)h.advance(5*MIN-1000);
 }
 assert.equal(h.post().filter(x=>x[1]===C.PHASES.source.workflow).length,0);
 assert.equal(Object.keys(state.attempts).filter(x=>x.startsWith('selection|')).length,3);
});

test('API backoff, regression and malformed checkpoint fail closed',async()=>{
 const h=harness();let reads=0;h.client.readLatest=async()=>{reads++;throw Error('offline');};let r=await h.tick(C.createControl(NOW));assert.equal(r.health.available,false);assert.equal(r.control.nextApiAt,NOW+MIN);
 h.advance(1000);r=await h.tick(r.control);assert.equal(reads,2);assert.equal(r.health.reason,'api_backoff');assert.equal(h.post().length,0);
 const bad=C.createControl(NOW);bad.nextApiAt='corrupt';assert.throws(()=>C.validateControl(bad),/invalid_control_backoff/);
 const prior=C.createControl(NOW);prior.lastTickAt=h.now()+1;await assert.rejects(h.tick(prior),/clock_regression/);
 const reg=harness({selectionAge:6*MIN}),state=C.createControl(NOW);state.watermarks.selectionAt=NOW;const out=await reg.tick(state);assert.ok(out.events.some(x=>x.type==='watchdog_data_regression'));assert.equal(reg.post().length,0);
});

test('handoff skips paused, canceled, disabled and rapid failed sessions without API calls',async()=>{
 const client={listRuns:async()=>{throw Error('must not call');},dispatch:async()=>{throw Error('must not dispatch');}};
 for(const options of [{paused:true},{cancelled:true},{continueChain:false},{jobStatus:'failure',startedAt:NOW-MIN}]){const r=await C.handoff({client,now:NOW,...options});assert.equal(r.dispatched,false);}
});

test('handoff preserves branch and duration, ignores itself and never replaces an already queued successor',async()=>{
 const calls=[],client={listRuns:async()=>[{id:1,status:'in_progress'}],dispatch:async(...a)=>{calls.push(a);return {id:2};}};
 const r=await C.handoff({client,currentRunId:1,minutes:8,dataBranch:C.DATA_BRANCHES[0],now:NOW});assert.equal(r.dispatched,true);assert.equal(r.continuityGuaranteed,false);assert.deepEqual(calls[0],[C.SELF,{inputs:{duration_minutes:'8',continue_chain:'true',data_branch:C.DATA_BRANCHES[0]}}]);
 client.listRuns=async()=>[{id:1,status:'in_progress'},{id:3,status:'queued'}];const s=await C.handoff({client,currentRunId:1,now:NOW});assert.equal(s.reason,'successor_already_active_or_queued');assert.equal(calls.length,1);
});

test('workflow only writes its new data branches, includes every referenced checkpoint directory and gates hourly production',()=>{
 const y=fs.readFileSync(path.join(__dirname,'hl-v4-v6-forward.yml'),'utf8');
 assert.match(y,/timeout-minutes: 350/);assert.match(y,/cancel-in-progress: false/);assert.match(y,/actions: write/);assert.match(y,/contents: write/);
 assert.match(y,/HL_FORWARD_AUTOSTART == 'true'/);assert.match(y,/HL_FORWARD_PAUSED != 'true'/);assert.match(y,/!cancelled\(\)/);
 assert.match(y,/for f in state\.json latest\.json control\.json runs ledgers observations opportunities archives candles/);
 assert.match(y,/retention-days: 7/);assert.match(y,/GH_TOKEN: \$\{\{ github\.token \}\}/);
 const artifact=y.slice(y.indexOf('- name: Archive only'),y.indexOf('- name: Request successor'));
 assert.match(artifact,/data\/latest\.json/);assert.match(artifact,/data\/control\.json/);assert.match(artifact,/data\/run-manifest\.json/);
 assert.doesNotMatch(artifact,/data\/state\.json|data\/run-artifacts|retention-days: 90/);
 assert.match(y,/HL_COMPARE_SCANNER_DIR: \$\{\{ github\.workspace \}\}\/source\/v6-source/);
 assert.doesNotMatch(y,/push origin.*hl-v4-candle-data|push origin.*hl-select-data|telegram\.json|\.venv|\bPAT\b|\bKEYCHAIN\b/i);
 assert.ok(y.indexOf('--validate-only true')<y.indexOf('for f in state.json'),'final checkpoint is validated before staging');
 assert.match(y,/hl-v4-v6-forward-smoke-001\|hl-v4-v6-forward-data-001/);
 assert.equal((y.match(/case "\$DATA_BRANCH" in hl-v4-v6-forward-smoke-001\|hl-v4-v6-forward-data-001\|hl-v4-v6-forward-smoke-002\|hl-v4-v6-forward-smoke-003\|hl-v4-v6-forward-smoke-004/g)||[]).length,2);
});
