'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {API,WINDOW,requestWeight,createClient}=require('./public_client.cjs');
const candle={type:'candleSnapshot',req:{coin:'BTC',interval:'1m',startTime:1000000,endTime:1000000+220*60000}};
const response=(value={ok:true})=>({ok:true,status:200,json:async()=>value});
test('only fixed credential-free public info requests are sent and response receipt/raw provenance is retained',async()=>{
  let at=1000000;const calls=[],raw=[];const c=createClient({now:()=>at,fetchFn:async(url,options)=>{calls.push({url,options});at+=9;return response([{universe:[]},[]]);},rawSink:x=>raw.push(x)});
  const x=await c({type:'metaAndAssetCtxs'});assert.equal(x.sentAt,1000000);assert.equal(x.receivedAt,1000009);assert.equal(x.sequence,1);assert.deepEqual(x.data,[{universe:[]},[]]);
  assert.equal(calls[0].url,API);assert.equal(calls[0].options.credentials,'omit');assert.equal(calls[0].options.method,'POST');assert.deepEqual(calls[0].options.headers,{'Content-Type':'application/json'});assert.equal(raw[0].sequence,1);assert.deepEqual(raw[0].response,x.data);
  for(const b of [{type:'userFills',user:'0xsecret'},{type:'exchange',action:{}},{type:'metaAndAssetCtxs',token:'secret'},{type:'l2Book',coin:'BTC',user:'address'},{type:'candleSnapshot',req:{coin:'BTC',interval:'5m',startTime:0,endTime:1}}])await assert.rejects(c(b));
  assert.equal(calls.length,1);assert.equal(c.stats.successes,1);assert.equal(c.stats.totalWeightInWindow,20);
});
test('full timeframe request weights include 1m and reject invalid or oversized reservation policy',async()=>{
  assert.equal(requestWeight(candle),24);assert.equal(requestWeight({type:'l2Book',coin:'DOGE'}),2);assert.equal(requestWeight({type:'fundingHistory',coin:'SOL',startTime:0,endTime:100}),20);
  const c=createClient({now:()=>1000});await assert.rejects(c.reserve(651,'scan'),/exceeds_budget/);assert.throws(()=>c.setObserverReserve(901));await assert.rejects(c.reserve(1,'invalid'));
});
test('a waiting scan does not hold a FIFO lock over urgent observations',async()=>{
  let at=1000,release;const sleeps=[];const c=createClient({now:()=>at,sleep:ms=>new Promise(r=>{sleeps.push(ms);release=r;}),fetchFn:async()=>response()});
  await c.reserve(650,'scan');let scanDone=false;const p=c.reserve(1,'scan').then(()=>scanDone=true);await Promise.resolve();assert.equal(sleeps.length,1);
  await c.reserve(350,'observe');assert.equal(scanDone,false);assert.equal(c.stats.totalWeightInWindow,1000);
  at+=WINDOW;release();await p;assert.equal(scanDone,true);assert.equal(c.stats.totalWeightInWindow,1);
});
test('a prepaid first attempt is not charged twice, but every retry consumes fresh shared budget',async()=>{
  let at=1000000,calls=0;const c=createClient({now:()=>at,sleep:async ms=>{at+=ms;},fetchFn:async()=>++calls===1?{ok:false,status:429,json:async()=>({})}:response([])});
  await c.reserve(24,'scan');const r=await c(candle,{reserved:true});assert.deepEqual(r.data,[]);assert.equal(calls,2);assert.equal(c.stats.totalWeightInWindow,48);assert.equal(c.stats.retries,1);
});
test('cancellation interrupts budget waiting without making a public call',async()=>{
  let at=1000,stop=false,calls=0;const c=createClient({now:()=>at,shouldStop:()=>stop,sleep:async ms=>{at+=ms;stop=true;},fetchFn:async()=>{calls++;return response();}});
  await c.reserve(650,'scan');await assert.rejects(c({type:'l2Book',coin:'BTC'}),/stopped/);assert.equal(calls,0);
});
test('network, JSON and evidence-sink errors fail closed without logging unsanitized exception data',async()=>{
  const raw=[];const c=createClient({now:()=>1000,rawSink:x=>raw.push(x),fetchFn:async()=>{throw Error('secret-token-123');}});
  await assert.rejects(c({type:'metaAndAssetCtxs'},{attempts:1}),/public_network_or_timeout/);assert.equal(JSON.stringify(raw).includes('secret-token'),false);
  const j=createClient({now:()=>1000,fetchFn:async()=>({ok:true,status:200,json:async()=>{throw Error('body');}})});await assert.rejects(j({type:'metaAndAssetCtxs'},{attempts:1}),/public_invalid_json/);
  const sink=createClient({now:()=>1000,fetchFn:async()=>response(),rawSink:()=>{throw Error('disk');}});await assert.rejects(sink({type:'metaAndAssetCtxs'}),/raw_evidence_sink_failed/);assert.equal(sink.stats.rawErrors,1);
});
test('observer reserve can grow dynamically and regressed clocks are refused',async()=>{
  let at=1000;const c=createClient({now:()=>at});c.setObserverReserve(800);assert.equal(c.stats.scanCeiling,200);await assert.rejects(c.reserve(201),/exceeds_budget/);await c.reserve(200);at=999;assert.throws(()=>c.stats,/clock_regressed/);
});
test('a scan-specific deadline interrupts budget starvation while the cloud session and urgent observations stay alive',async()=>{
  let at=1000,fetches=0;const deadline=at+10*60000;
  let pressureAt=at;
  // Each sleep interval renews the shared load before it can age out.
  const pressured=createClient({now:()=>at,shouldStop:()=>false,sleep:async ms=>{at+=ms;if(at-pressureAt>=59000){pressureAt=at;await pressured.reserve(950,'observe');}},fetchFn:async()=>{fetches++;return response();}});
  await pressured.reserve(1000,'observe');
  // Force the scan ceiling below the rolling observer load for the full10min.
  pressured.setObserverReserve(900);
  await assert.rejects(pressured({type:'metaAndAssetCtxs'},{shouldStop:()=>at>=deadline}),/public_operation_stopped/);
  assert.ok(at>=deadline);assert.equal(fetches,0);
  pressured.setObserverReserve(0);await pressured({type:'l2Book',coin:'BTC'},{priority:'observe'});assert.equal(fetches,1);
});
