'use strict';
// Fixed unauthenticated market-info endpoint. This module cannot send orders,
// access users, carry credentials, or choose another host.
const API='https://api.hyperliquid.xyz/info',WINDOW=60050,LIMIT=1000;
const INTERVALS=Object.freeze({'1m':60000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000});
const clone=x=>JSON.parse(JSON.stringify(x));
const stamp=x=>Number.isSafeInteger(x)&&x>=0;
function error(message){const e=Error(message);e.safeForLog=true;return e;}
function assert(x,message){if(!x)throw error(message);}
function keys(x,allowed){assert(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>allowed.includes(k)),'public_request_fields_not_allowed');}
function coin(x){assert(typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(x),'invalid_public_coin');}
function requestWeight(body){
  assert(body&&typeof body==='object'&&!Array.isArray(body),'invalid_public_request');
  if(body.type==='metaAndAssetCtxs'){keys(body,['type']);return 20;}
  if(body.type==='l2Book'){keys(body,['type','coin']);coin(body.coin);return 2;}
  if(body.type==='fundingHistory'){
    keys(body,['type','coin','startTime','endTime']);coin(body.coin);
    assert(stamp(body.startTime)&&stamp(body.endTime)&&body.endTime>=body.startTime,'invalid_public_funding_range');return 20;
  }
  assert(body.type==='candleSnapshot','public_request_type_not_allowed');keys(body,['type','req']);keys(body.req,['coin','interval','startTime','endTime']);
  coin(body.req.coin);const ms=INTERVALS[body.req.interval];
  assert(ms&&stamp(body.req.startTime)&&stamp(body.req.endTime)&&body.req.endTime>=body.req.startTime,'invalid_public_candle_range');
  return 20+Math.max(1,Math.ceil(Math.min(5000,Math.ceil((body.req.endTime-body.req.startTime)/ms)+2)/60));
}
function createClient({fetchFn=fetch,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),rawSink=()=>{},shouldStop=()=>false}={}){
  assert(typeof fetchFn==='function'&&typeof now==='function'&&typeof sleep==='function'&&typeof rawSink==='function'&&typeof shouldStop==='function','invalid_public_client_dependencies');
  const budget=[];let observerReserve=350,sequence=0,lastClock=null;
  const counters={requests:0,attempts:0,successes:0,failures:0,retries:0,budgetWaits:0,rawErrors:0};
  function clock(){const at=now();assert(stamp(at)&&(!stamp(lastClock)||at>=lastClock),'public_clock_regressed');lastClock=at;return at;}
  function check(operationShouldStop){assert(!shouldStop(),'public_observation_stopped');assert(!operationShouldStop||!operationShouldStop(),'public_operation_stopped');}
  function prune(at){while(budget.length&&at-budget[0].at>=WINDOW)budget.shift();}
  async function delay(ms,operationShouldStop){for(let left=ms;left>0;left-=Math.min(left,500)){check(operationShouldStop);await sleep(Math.min(left,500));clock();}check(operationShouldStop);}
  async function reserve(weight,priority='scan',operationShouldStop=()=>false){
    assert(['scan','observe'].includes(priority)&&Number.isInteger(weight)&&weight>0,'invalid_public_reservation');
    assert(typeof operationShouldStop==='function','invalid_public_stop_policy');
    assert(weight<=LIMIT-(priority==='scan'?observerReserve:0),'public_final_batch_exceeds_budget');
    // No FIFO lock: a waiting scan must not block time-sensitive observations.
    for(;;){
      check(operationShouldStop);const at=clock();prune(at);const cap=LIMIT-(priority==='scan'?observerReserve:0),used=budget.reduce((n,x)=>n+x.weight,0);
      assert(weight<=cap,'public_final_batch_exceeds_budget');
      if(used+weight<=cap){budget.push({at,weight,priority});return;}
      counters.budgetWaits++;await delay(250,operationShouldStop);
    }
  }
  async function sink(row){try{await rawSink(clone(row));}catch{counters.rawErrors++;throw error('public_raw_evidence_sink_failed');}}
  async function request(body,{priority='scan',reserved=false,attempts=3,timeoutMs=9000,shouldStop:operationShouldStop=()=>false}={}){
    const weight=requestWeight(body),fixed=clone(body);assert(['scan','observe'].includes(priority),'invalid_public_priority');
    assert(typeof operationShouldStop==='function','invalid_public_stop_policy');
    assert(Number.isInteger(attempts)&&attempts>=1&&attempts<=3&&Number.isInteger(timeoutMs)&&timeoutMs>=100&&timeoutMs<=20000,'invalid_public_attempt_policy');
    counters.requests++;
    for(let attempt=0;attempt<attempts;attempt++){
      check(operationShouldStop);if(!reserved||attempt>0)await reserve(weight,priority,operationShouldStop);check(operationShouldStop);
      const sentAt=clock(),row={sequence:++sequence,request:clone(fixed),priority,attempt:attempt+1,sentAt};counters.attempts++;
      let result,failed;
      try{
        const r=await fetchFn(API,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',body:JSON.stringify(fixed),signal:AbortSignal.timeout(timeoutMs)});
        row.httpStatus=r.status;if(!r.ok)throw error('public_http_'+r.status);
        try{row.response=await r.json();}catch{throw error('public_invalid_json');}
        row.receivedAt=clock();check(operationShouldStop);result={data:clone(row.response),sentAt,receivedAt:row.receivedAt,sequence:row.sequence};
      }catch(e){row.receivedAt=clock();row.error=e.safeForLog?e.message:'public_network_or_timeout';failed=error(row.error);}
      await sink(row);
      if(!failed){counters.successes++;return result;}
      counters.failures++;if(attempt+1>=attempts)throw failed;counters.retries++;await delay(1000*(attempt+1),operationShouldStop);
    }
  }
  request.reserve=reserve;
  request.setObserverReserve=value=>{assert(Number.isInteger(value)&&value>=0&&value<=900,'invalid_observer_reserve');observerReserve=value;};
  request.getStats=()=>{const at=clock();prune(at);return {...counters,observerReserve,totalWeightInWindow:budget.reduce((n,x)=>n+x.weight,0),scanCeiling:LIMIT-observerReserve};};
  Object.defineProperty(request,'stats',{get:()=>request.getStats()});
  return request;
}
module.exports={API,INTERVALS,WINDOW,LIMIT,requestWeight,createClient};
