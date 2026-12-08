'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),F=require('./features.cjs');
const T=Date.UTC(2026,11,8,12,8),H=F.HOUR,D=F.DAY;
function funding(t=T){const last=Math.floor(t/H)*H;return Array.from({length:720},(_,i)=>({coin:'BTC',time:last-(719-i)*H+76,fundingRate:String(i/1e6),premium:String(i/1e5)}));}
function prior(end=T-1000,{skipIndex=-1}={}){const target=end-D;return Array.from({length:99},(_,i)=>({coin:'BTC',runId:'run-'+i,receivedAt:target-8*60000+i*15*60000,openInterest:String(100+i)})).filter((r,i)=>i!==skipIndex&&r.receivedAt<end);}
function input(extra={}){return {coin:'BTC',side:'L',recommendationAt:T,currentRunId:'current',current:{receivedAt:T-1000,funding:'0.0007',premium:'0.007',openInterest:'250'},fundingRows:funding(),fundingObservedAt:T+2000,history:prior(),...extra};}
test('720 actual hourly rows normalize +76ms, exclude future/old data, preserve late receipt provenance',()=>{
  const x=input();x.fundingRows.push({time:T+1,fundingRate:999,premium:999},{time:T-31*D,fundingRate:-999,premium:-999});const r=F.decide(x);
  assert.equal(r.fundingEvidence.timeComplete,true);assert.equal(r.fundingEvidence.rows.length,720);assert.equal(r.fundingEvidence.excludedFutureRows,1);assert.equal(r.fundingEvidence.excludedOlderRows,1);assert.equal(r.fundingEvidence.retrievedAfterRecommendation,true);assert.equal(r.h1.status,'skip');assert.equal(r.h2.status,'skip');assert.ok(r.fundingEvidence.rows.every(x=>x.time<T&&x.time>=T-30*D));
});
test('nearest rank H1/H2 thresholds use inclusive fixed side-specific comparisons',()=>{
  const w=F.fundingWindow(input()),q20=.000143,q80=.000575;
  assert.equal(F.distributionDecision({side:'L',value:q80,field:'fundingRate',history:w}).status,'skip');
  assert.equal(F.distributionDecision({side:'L',value:q80-1e-9,field:'fundingRate',history:w}).status,'enter');
  assert.equal(F.distributionDecision({side:'S',value:q20,field:'fundingRate',history:w}).status,'skip');
  assert.equal(F.distributionDecision({side:'S',value:q20+1e-9,field:'fundingRate',history:w}).status,'enter');
});
test('funding and premium availability are independent, missing rates are never numeric zero',()=>{
  const x=input();x.fundingRows[0].premium=null;let r=F.decide(x);assert.equal(r.h1.status,'skip');assert.equal(r.h2.status,'unknown');
  x.fundingRows=funding();x.fundingRows[0].fundingRate='';r=F.decide(x);assert.equal(r.h1.status,'unknown');assert.equal(r.h2.status,'skip');
  for(const v of [null,undefined,'',true,false,{},[],NaN,Infinity])assert.equal(F.numeric(v),null);
});
test('all-tied distributions retain percentile interval and obey preregistered inclusive thresholds',()=>{
  const x=input();x.fundingRows=x.fundingRows.map(r=>({...r,fundingRate:'0',premium:'0'}));x.current.funding='0';
  for(const side of ['L','S']){x.side=side;const r=F.decide(x);assert.equal(r.h1.status,'skip');assert.equal(r.h1.percentileRank.strictBelow,0);assert.equal(r.h1.percentileRank.atOrBelow,100);assert.equal(r.h1.percentileRank.equalCount,720);}
});
test('incomplete, gapped, conflicting, wrong-coin and malformed historical timestamps stay unknown',()=>{
  for(const mutate of [x=>x.fundingRows.pop(),x=>{x.fundingRows[0].time-=H;},x=>x.fundingRows.push({...x.fundingRows[0],fundingRate:99}),x=>{x.fundingRows[0].coin='ETH';},x=>{x.fundingRows[0].time+=300000;}]){const x=input();mutate(x);const r=F.decide(x);assert.equal(r.h1.status,'unknown');assert.equal(r.h2.status,'unknown');}
  const x=input();x.fundingRows.push({...x.fundingRows[0]});assert.equal(F.decide(x).h1.status,'skip','identical pagination overlap is idempotent');
});
test('funding exact decision timestamp is excluded and 30-day lower boundary is inclusive',()=>{
  const t=Date.UTC(2026,11,8,12),rows=Array.from({length:720},(_,i)=>({time:t-720*H+i*H,fundingRate:'0',premium:'0'}));rows.push({time:t,fundingRate:99,premium:99});const w=F.fundingWindow({coin:'BTC',recommendationAt:t,fundingRows:rows});assert.equal(w.timeComplete,true);assert.equal(w.rows[0].time,t-30*D);assert.equal(w.rows.at(-1).time,t-H);assert.equal(w.excludedFutureRows,1);
});
test('missing, future or stale current metadata produces unknown decisions',()=>{
  for(const at of [T+1,T-15001,null]){const x=input();x.current.receivedAt=at;const r=F.decide(x);for(const k of ['h1','h2','h3'])assert.equal(r[k].status,'unknown');}
});
test('OI24h uses only prior runs and interpolates an exact24h baseline from predecision observations',()=>{
  const x=input(),r=F.decide(x),h=r.h3;assert.equal(h.status,'enter');assert.equal(h.targetTime,x.current.receivedAt-D);assert.equal(h.baselineEstimated,true);assert.ok(h.baselineBefore.receivedAt<h.targetTime);assert.ok(h.baselineAfter.receivedAt>h.targetTime);assert.ok(h.sourceObservations.every(p=>p.receivedAt<x.current.receivedAt&&p.runId!=='current'));assert.ok(h.maxObservedGapMs<=20*60000);assert.equal(h.baselineOI,100+8/15);
});
test('OI zero or negative24h change skips, positive change enters independently of long/short',()=>{
  const x=input();for(const side of ['L','S']){x.side=side;let r=F.decide(x);x.current.openInterest=r.h3.baselineOI;assert.equal(F.decide(x).h3.status,'skip');x.current.openInterest=r.h3.baselineOI*.99;assert.equal(F.decide(x).h3.status,'skip');x.current.openInterest=r.h3.baselineOI*1.01;assert.equal(F.decide(x).h3.status,'enter');}
});
test('observed current OI zero is a100% decline, while zero24h baseline is undefined',()=>{
  const x=input();x.current.openInterest='0';const r=F.decide(x);assert.equal(r.h3.status,'skip');assert.equal(r.h3.change24h,-1);
  x.history=x.history.map(p=>({...p,openInterest:'0'}));assert.equal(F.decide(x).h3.status,'unknown');assert.equal(F.decide(x).h3.reason,'zero_24h_oi_baseline');
});
test('OI cold startup or a missing15m observation creates unknown, never a fabricated change',()=>{
  const x=input({history:[]});assert.equal(F.decide(x).h3.status,'unknown');x.history=prior(T-1000,{skipIndex:30});const r=F.decide(x);assert.equal(r.h3.status,'unknown');assert.equal(r.h3.reason,'oi_observation_gap');assert.equal(r.h3.maxObservedGapMs,30*60000);
});
test('OI ignores future observations, current-run records and other coins without leaking their values',()=>{
  const x=input(),before=F.decide(x).h3;x.history.push({coin:'BTC',runId:'current',receivedAt:T-D-60000,openInterest:999999},{coin:'BTC',runId:'future',receivedAt:T+1,openInterest:999999},{coin:'ETH',runId:'other',receivedAt:T-D-60000,openInterest:999999});assert.deepEqual(F.decide(x).h3,before);
});
test('OI nonnumeric values, absent run IDs and conflicting repeated timestamps remain unknown',()=>{
  for(const mutate of [x=>{x.history[20].openInterest=null;},x=>{x.history[20].runId='';},x=>x.history.push({...x.history[20],openInterest:999})]){const x=input();mutate(x);assert.equal(F.decide(x).h3.status,'unknown');}
});
test('pure decisions do not mutate original source evidence or prior-run history',()=>{const x=input(),before=JSON.stringify(x);F.decide(x);assert.equal(JSON.stringify(x),before);});
