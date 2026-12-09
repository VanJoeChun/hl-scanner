'use strict';
// GitHub control for this new observer only; no exchange credentials or orders.
const REPO='VanJoeChun/hl-scanner',WORKFLOW='hl-flow-oi-observe.yml',BRANCH='hl-flow-oi-data-001',MIN=60000;
const safe=m=>{const e=Error(m);e.safeForLog=true;return e;};
function duration(v){const n=Number(v);if(!Number.isInteger(n)||n<2||n>315)throw safe('duration_must_be_2_to_315');return n;}
function createClient({token,fetchFn=fetch}={}){
  if(typeof token!=='string'||!token.trim())throw safe('ephemeral_github_token_missing');
  async function request(method,endpoint,body){
    const expected='/repos/'+REPO+'/actions/workflows/'+WORKFLOW;
    if(!(method==='GET'&&endpoint===expected+'/runs?per_page=30'||method==='POST'&&endpoint===expected+'/dispatches'))throw safe('github_endpoint_not_allowed');
    let r;try{r=await fetchFn('https://api.github.com'+endpoint,{method,headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});}catch{throw safe('github_network_or_timeout');}
    if(!r.ok)throw safe('github_http_'+r.status);if(r.status===204)return {};try{return await r.json();}catch{throw safe('github_response_invalid');}
  }
  return {listRuns:async()=>{const r=await request('GET','/repos/'+REPO+'/actions/workflows/'+WORKFLOW+'/runs?per_page=30');if(!Array.isArray(r.workflow_runs))throw safe('github_runs_schema');return r.workflow_runs;},dispatch:()=>request('POST','/repos/'+REPO+'/actions/workflows/'+WORKFLOW+'/dispatches',{ref:'main',inputs:{duration_minutes:'315',continue_chain:'true'}})};
}
async function handoff({client,currentRunId,continueChain=true,cancelled=false,paused=false,jobStatus='success',startedAt,now=Date.now()}={}){
  if(!continueChain||cancelled||paused)return {dispatched:false,reason:cancelled?'cancelled':paused?'paused':'chain_disabled'};
  if(jobStatus!=='success'&&(!Number.isFinite(startedAt)||now-startedAt<5*MIN))return {dispatched:false,reason:'short_failed_run_no_fast_restart'};
  const runs=await client.listRuns(),other=runs.filter(r=>r.status!=='completed'&&String(r.id)!==String(currentRunId));
  if(other.length)return {dispatched:false,reason:'successor_already_active_or_queued',runIds:other.map(r=>String(r.id))};
  await client.dispatch();return {dispatched:true,repository:REPO,workflow:WORKFLOW,branch:BRANCH,nextDurationMinutes:315,continuityGuaranteed:false};
}
async function main(argv){
  if(process.env.GITHUB_REPOSITORY!==REPO)throw safe('wrong_deployment_repository');
  const [command,...rest]=argv;if(command==='validate'){duration(rest[0]);console.log(JSON.stringify({repository:REPO,workflow:WORKFLOW,branch:BRANCH,minutes:duration(rest[0]),ordersEnabled:false}));return;}
  if(command!=='handoff')throw safe('use_validate_or_handoff');
  const value=await handoff({client:createClient({token:process.env.GH_TOKEN}),currentRunId:process.env.GITHUB_RUN_ID,continueChain:process.env.CONTINUE_CHAIN==='true',cancelled:process.env.FLOW_JOB_STATUS==='cancelled',paused:process.env.HL_FLOW_OI_PAUSED==='true',jobStatus:process.env.FLOW_JOB_STATUS,startedAt:Date.parse(process.env.FLOW_STARTED_AT)});console.log(JSON.stringify(value));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.safeForLog?e.message:'flow_deployment_control_failed');process.exitCode=1;});
module.exports={REPO,WORKFLOW,BRANCH,duration,createClient,handoff};
