'use strict';
// Repository-scoped GitHub control only. Never contacts an exchange or a wallet.
// A hosted job supplies its ephemeral GITHUB_TOKEN in memory; no PAT/Keychain.
const REPO='VanJoeChun/hl-scanner',BASE='/repos/'+REPO,SELF='hl-v4-v6-forward.yml',MINUTE=60000;
const DATA_BRANCHES=Object.freeze(['hl-v4-v6-forward-smoke-001','hl-v4-v6-forward-data-001','hl-v4-v6-forward-smoke-002','hl-v4-v6-forward-smoke-003','hl-v4-v6-forward-smoke-004']);
const PHASES=Object.freeze({source:{workflow:'hl-v4-observe.yml',branch:'hl-v4-candle-data-001',cadenceMs:15*MINUTE,maxAgeMs:20*MINUTE},selection:{workflow:'hl-select-observe.yml',branch:'hl-select-data-001',cadenceMs:5*MINUTE,maxAgeMs:10*MINUTE}});
const POLICY=Object.freeze({id:'hl-v4-v6-cloud-control-001',repo:REPO,maxAttemptsPerSlot:2,attemptWindows:'per_phase_cadence: source15m_selection5m',visibilityGraceMs:3*MINUTE,retryBaseMs:MINUTE,minimumDispatchSeparationMs:MINUTE});
const clone=x=>JSON.parse(JSON.stringify(x)),stamp=x=>Number.isSafeInteger(x)&&x>=0;
const assert=(ok,message)=>{if(!ok)throw safeError(message);};
function safeError(message,status){const e=Error(message);e.safeForLog=true;if(status)e.status=status;return e;}
function date(x){if(stamp(x))return x;const t=typeof x==='string'?Date.parse(x):NaN;return stamp(t)?t:null;}
function runId(x){return x===null||x===undefined?null:String(x);}
function list(x){const a=Array.isArray(x)?x:x?.workflow_runs;assert(Array.isArray(a),'github_runs_schema');return a;}
function busy(runs){return runs.filter(r=>r&&r.status!=='completed');}
function started(r){return date(r?.run_started_at)??date(r?.created_at);}
function allowed(method,endpoint){
  const workflows=[PHASES.source.workflow,PHASES.selection.workflow,SELF];
  if(method==='POST')return workflows.some(w=>endpoint===BASE+'/actions/workflows/'+w+'/dispatches');
  if(method!=='GET')return false;
  if(workflows.some(w=>endpoint===BASE+'/actions/workflows/'+w+'/runs?per_page=30'))return true;
  if(new RegExp('^'+BASE+'/actions/runs/[0-9]+$').test(endpoint))return true;
  return Object.values(PHASES).some(p=>endpoint===BASE+'/contents/latest.json?ref='+p.branch);
}
function inputs({minutes=315,continueChain=true,dataBranch=DATA_BRANCHES[1]}={}){
  const n=Number(minutes);assert(Number.isInteger(n)&&n>=2&&n<=330,'duration_minutes_must_be_2_to_330');
  assert(typeof continueChain==='boolean','continue_chain_must_be_boolean');assert(DATA_BRANCHES.includes(dataBranch),'data_branch_not_allowed');
  return {duration_minutes:String(n),continue_chain:String(continueChain),data_branch:dataBranch};
}
function createClient({token,fetchFn=fetch,now=Date.now}={}){
  assert(typeof token==='string'&&token.trim(),'ephemeral_github_token_missing');
  async function api(method,endpoint,{raw=false,body}={}){
    assert(allowed(method,endpoint),'github_endpoint_not_allowed');
    const headers={Authorization:'Bearer '+token,Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'hl-v4-v6-forward-control'};
    if(method==='POST')headers['Content-Type']='application/json';let r;
    try{r=await fetchFn('https://api.github.com'+endpoint,{method,headers,...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});}catch{throw safeError('github_network_or_timeout');}
    if(!r.ok)throw safeError('github_http_'+r.status,r.status);
    if(r.status===204)return {};
    try{const value=await r.text();return value.trim()?JSON.parse(value):{};}catch{throw safeError('github_invalid_json');}
  }
  return {now,
    async listRuns(workflow){assert([PHASES.source.workflow,PHASES.selection.workflow,SELF].includes(workflow),'workflow_not_allowed');return list(await api('GET',BASE+'/actions/workflows/'+workflow+'/runs?per_page=30'));},
    async getRun(id){assert(/^\d+$/.test(String(id)),'run_id_not_allowed');return api('GET',BASE+'/actions/runs/'+id);},
    async readLatest(branch){assert(Object.values(PHASES).some(p=>p.branch===branch),'branch_not_allowed');return api('GET',BASE+'/contents/latest.json?ref='+branch,{raw:true});},
    async dispatch(workflow,{inputs:values}={}){
      assert([PHASES.source.workflow,PHASES.selection.workflow,SELF].includes(workflow),'workflow_not_allowed');
      let body={ref:'main'};
      if(workflow===SELF){assert(values&&Object.keys(values).sort().join(',')==='continue_chain,data_branch,duration_minutes','self_dispatch_inputs_missing');assert(['true','false'].includes(values.continue_chain),'continue_chain_must_be_boolean');body.inputs=inputs({minutes:values.duration_minutes,continueChain:values.continue_chain==='true',dataBranch:values.data_branch});}
      else assert(values===undefined,'existing_workflow_inputs_forbidden');
      const r=await api('POST',BASE+'/actions/workflows/'+workflow+'/dispatches',{body});return {id:r.workflow_run_id||r.id||null};
    }
  };
}
function createControl(now=Date.now()){assert(stamp(now),'invalid_control_clock');return {schema:POLICY.id,startedAt:now,lastTickAt:null,pending:{source:null,selection:null},attempts:{},nextRetryAt:{source:0,selection:0},lastDispatchAt:{source:null,selection:null},watermarks:{sourceAt:0,selectionAt:0},apiFailures:0,nextApiAt:0};}
function validateControl(c){
  assert(c?.schema===POLICY.id&&stamp(c.startedAt)&&(c.lastTickAt===null||stamp(c.lastTickAt))&&c.pending&&c.attempts&&c.nextRetryAt&&c.lastDispatchAt&&c.watermarks,'invalid_cloud_control');
  assert(Number.isInteger(c.apiFailures)&&c.apiFailures>=0&&stamp(c.nextApiAt),'invalid_control_backoff');
  for(const phase of Object.keys(PHASES)){assert(stamp(c.nextRetryAt[phase])&&stamp(c.watermarks[phase+'At'])&&(c.lastDispatchAt[phase]===null||stamp(c.lastDispatchAt[phase])),'invalid_control_watermark');const p=c.pending[phase];if(p)assert(stamp(p.at)&&Array.isArray(p.beforeIds)&&p.beforeIds.every(x=>typeof x==='string')&&stamp(p.beforeDataAt)&&Number.isSafeInteger(p.slot)&&p.slot===Math.floor(p.at/PHASES[phase].cadenceMs)&&Number.isInteger(p.attempt)&&p.attempt>=1&&p.attempt<=2&&(p.runId===null||typeof p.runId==='string'),'invalid_control_intent');}
  for(const [key,x] of Object.entries(c.attempts))assert(/^(source|selection)\|\d+$/.test(key)&&Number.isInteger(x)&&x>=0&&x<=2,'invalid_control_attempts');return c;
}
function observation(phase,runs,latest,now){
  const valid=latest&&stamp(latest.updatedAt)&&latest.updatedAt<=now+5000&&Array.isArray(latest.errors)&&!latest.errors.length;
  const dataAt=valid?Math.min(latest.updatedAt,now):0,key=String(latest?.runId||'').split('-')[0],match=runs.find(r=>runId(r.id)===key);
  return {dataAt,valid:!!valid,ageMs:dataAt?now-dataAt:null,startAt:valid?Math.min(date(latest.oiReceivedAt)??started(match)??dataAt,now):0,dataRunId:runId(match?.id),sourceDataAt:phase==='selection'&&stamp(latest?.v4Source?.lastRunAt)?latest.v4Source.lastRunAt:0,busyRunIds:busy(runs).map(r=>runId(r.id))};
}
async function watchdogTick(input,client,{now=Date.now(),persist}={}){
  validateControl(input);assert(stamp(now),'invalid_watchdog_clock');assert(typeof persist==='function','durable_persist_callback_required');const control=clone(input),events=[];
  assert(control.lastTickAt===null||now>=control.lastTickAt,'watchdog_clock_regression');
  const refresh=()=>{if(typeof client.now==='function'){const n=client.now();assert(stamp(n)&&n>=now,'watchdog_clock_regression');now=n;}};
  const event=(type,x={})=>events.push({type,at:now,...x}),save=async()=>{control.lastTickAt=now;await persist(clone(control));};
  const finish=async health=>{await save();return {control,events,health};};
  if(now<control.nextApiAt)return finish({available:false,reason:'api_backoff'});
  const rows={},latest={};try{
    const values=await Promise.all(Object.values(PHASES).flatMap(p=>[client.listRuns(p.workflow),client.readLatest(p.branch)]));refresh();
    rows.source=list(values[0]);latest.source=values[1];rows.selection=list(values[2]);latest.selection=values[3];control.apiFailures=0;control.nextApiAt=0;
  }catch{refresh();control.apiFailures++;control.nextApiAt=now+Math.min(15*MINUTE,MINUTE*2**Math.min(4,control.apiFailures-1));event('watchdog_api_error',{nextApiAt:control.nextApiAt});return finish({available:false,reason:'api_error'});}
  const obs=Object.fromEntries(Object.keys(PHASES).map(p=>[p,observation(p,rows[p],latest[p],now)]));
  const health={available:true,source:obs.source,selection:obs.selection,sourceFresh:obs.source.valid&&obs.source.ageMs<=PHASES.source.maxAgeMs,selectionFresh:obs.selection.valid&&obs.selection.ageMs<=PHASES.selection.maxAgeMs};
  event('watchdog_observation',{...health});
  for(const phase of Object.keys(PHASES)){
    const spec=PHASES[phase],o=obs[phase];
    if(o.valid&&o.dataAt<control.watermarks[phase+'At']){event('watchdog_data_regression',{phase});continue;}
    if(o.valid)control.watermarks[phase+'At']=o.dataAt;
    const pending=control.pending[phase];
    if(pending){
      const candidates=rows[phase].filter(r=>runId(r.id)===pending.runId||!pending.beforeIds.includes(runId(r.id))&&(date(r.created_at)??0)>=pending.at-2000);
      if(busy(candidates).length){event('watchdog_dispatch_observed',{phase,runIds:busy(candidates).map(r=>runId(r.id))});continue;}
      const completed=candidates.filter(r=>r.status==='completed').sort((a,b)=>(date(b.updated_at)??0)-(date(a.updated_at)??0)),success=completed.find(r=>r.conclusion==='success');
      if(success&&o.valid&&(o.dataAt>pending.beforeDataAt||o.dataRunId===runId(success.id))){event('watchdog_dispatch_finished',{phase,runId:runId(success.id),conclusion:'success'});control.pending[phase]=null;control.nextRetryAt[phase]=0;}
      else if(success&&now-(date(success.updated_at)??pending.at)<=POLICY.visibilityGraceMs)continue;
      else if(completed.length||now-pending.at>POLICY.visibilityGraceMs){event('watchdog_dispatch_unresolved_or_failed',{phase,runId:runId(completed[0]?.id)});control.pending[phase]=null;control.nextRetryAt[phase]=now+MINUTE*2**(pending.attempt-1);}
      else continue;
    }
    // These are independent guards. A busy v4 scan must not suppress the T1 OI
    // heartbeat; T1 safely reads the previous committed v4 snapshot.
    if(busy(rows[phase]).length){event('watchdog_existing_run',{phase,runIds:o.busyRunIds});continue;}
    const due=!o.valid||!o.dataAt||now-o.startAt>=spec.cadenceMs||now-o.dataAt>=spec.cadenceMs;
    if(!due||now<control.nextRetryAt[phase])continue;
    const slot=Math.floor(now/spec.cadenceMs),key=phase+'|'+slot,attempt=(control.attempts[key]||0)+1;
    if(attempt>POLICY.maxAttemptsPerSlot){event('watchdog_retry_limit',{phase,slot});continue;}
    if(control.lastDispatchAt[phase]!==null&&now-control.lastDispatchAt[phase]<POLICY.minimumDispatchSeparationMs)continue;
    let freshRuns,freshData;try{freshRuns=list(await client.listRuns(spec.workflow));refresh();if(busy(freshRuns).length)continue;freshData=await client.readLatest(spec.branch);refresh();}catch{event('watchdog_preflight_error',{phase});control.nextRetryAt[phase]=now+MINUTE;continue;}
    if(observation(phase,freshRuns,freshData,now).dataAt>o.dataAt){event('watchdog_data_advanced',{phase});continue;}
    control.attempts[key]=attempt;control.lastDispatchAt[phase]=now;control.pending[phase]={at:now,attempt,slot,beforeIds:freshRuns.map(r=>runId(r.id)),beforeDataAt:o.dataAt,runId:null};
    for(const old of Object.keys(control.attempts)){const [oldPhase,oldSlot]=old.split('|');if(Number(oldSlot)<Math.floor(now/PHASES[oldPhase].cadenceMs)-8)delete control.attempts[old];}
    event('watchdog_dispatch_intent',{phase,workflow:spec.workflow,attempt});await save();
    try{const r=await client.dispatch(spec.workflow);control.pending[phase].runId=runId(r?.id);event('watchdog_dispatch_accepted',{phase,workflow:spec.workflow,runId:control.pending[phase].runId});}
    catch(e){event('watchdog_dispatch_error',{phase,status:Number.isInteger(e?.status)?e.status:null});if([401,403,404,422].includes(e?.status)){control.pending[phase]=null;control.nextRetryAt[phase]=(slot+1)*spec.cadenceMs;}else control.pending[phase].uncertain=true;}
    await save();
  }
  return finish(health);
}
async function handoff({client,minutes=315,continueChain=true,dataBranch=DATA_BRANCHES[1],paused=false,cancelled=false,currentRunId=null,startedAt=null,jobStatus='success',now=Date.now()}={}){
  const next=inputs({minutes,continueChain,dataBranch});
  if(paused||cancelled||!continueChain)return {dispatched:false,reason:paused?'paused':cancelled?'cancelled':'chain_disabled'};
  if(jobStatus!=='success'&&stamp(startedAt)&&now-startedAt<5*MINUTE)return {dispatched:false,reason:'short_failed_run_no_fast_restart'};
  const runs=list(await client.listRuns(SELF));
  const other=busy(runs).filter(r=>runId(r.id)!==runId(currentRunId));
  if(other.length)return {dispatched:false,reason:'successor_already_active_or_queued',runIds:other.map(r=>runId(r.id))};
  const r=await client.dispatch(SELF,{inputs:next});return {dispatched:true,workflow:SELF,inputs:next,runId:runId(r?.id),continuityGuaranteed:false};
}
async function main(argv){
  const command=argv[0],a={};for(let i=1;i<argv.length;i+=2){assert(['--minutes','--continue','--data-branch'].includes(argv[i])&&argv[i+1],'invalid_cloud_control_arguments');a[argv[i]]=argv[i+1];}
  assert(command==='handoff'||command==='validate','use_handoff_or_validate');
  const options={minutes:a['--minutes']??315,continueChain:(a['--continue']??'true')==='true',dataBranch:a['--data-branch']||DATA_BRANCHES[1]};
  assert(['true','false'].includes(a['--continue']??'true'),'invalid_continue_chain');inputs(options);
  if(command==='validate'){console.log(JSON.stringify(inputs(options)));return;}
  assert(process.env.GITHUB_REPOSITORY===REPO,'wrong_cloud_repository');
  const result=await handoff({...options,client:createClient({token:process.env.GH_TOKEN}),paused:String(process.env.HL_FORWARD_PAUSED||'').toLowerCase()==='true',cancelled:process.env.FORWARD_JOB_STATUS==='cancelled',currentRunId:process.env.GITHUB_RUN_ID,startedAt:date(process.env.FORWARD_STARTED_AT),jobStatus:process.env.FORWARD_JOB_STATUS||'success'});
  console.log(JSON.stringify(result));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e?.safeForLog?e.message:'cloud_control_failed');process.exitCode=1;});
module.exports={REPO,SELF,DATA_BRANCHES,PHASES,POLICY,allowed,inputs,createClient,createControl,validateControl,watchdogTick,handoff};
