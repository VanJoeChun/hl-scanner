'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),P=require('./paper.js'),Comparison=require('./comparison.js');
const START=Date.UTC(2026,11,7,12,1),clone=x=>JSON.parse(JSON.stringify(x));
function selected(now=START,coin='TEST'){
  const signal={coin,side:'L',score:6,criteria:[],asOf:now,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(now/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:0,fundingObservedAt:now};
  const book={coin,time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]};
  const plan=C.buildPlan(signal,book,{},now);assert.equal(plan.valid,true,plan.reasons.join('; '));return {signal,plan};
}
function observation(time,coin='TEST',px=99.97){return {book:{coin,time,receivedAt:time,bids:[{px:px-.02,sz:100}],asks:[{px,sz:100}]},markPx:px,oraclePx:px,contextReceivedAt:time};}
test('same selected recommendation produces frozen independent .75/8h and 1.5/24h shadows',()=>{
  const state=Comparison.create(START),rec=selected(),original=clone(rec),pair=Comparison.register(state,rec,'scan-1',START);
  const s=Comparison.snapshot(state,START).pairs[0];
  assert.deepEqual(rec,original);assert.equal(pair.baseline.initial,200);assert.equal(pair.candidate.initial,200);
  assert.equal(s.baseline.entry,s.candidate.entry);assert.ok(s.candidate.stop<s.baseline.stop);assert.ok(s.candidate.qty<s.baseline.qty);
  assert.equal(s.baseline.holdHours,8);assert.equal(s.candidate.holdHours,24);assert.equal(s.baseline.stopAtr,.75);assert.equal(s.candidate.stopAtr,1.5);
  rec.plan.stop=1;assert.notEqual(pair.source.plan.stop,1);assert.equal(Comparison.PROTOCOL.ordersEnabled,false);
});
test('paired shadow dedup does not suppress distinct recommendations because a portfolio is busy',()=>{
  const state=Comparison.create(START),pair=Comparison.register(state,selected(),'first',START);
  assert.equal(Comparison.register(state,selected(),'repeat',START),pair);assert.equal(state.pairs.length,1);
  Comparison.register(state,selected(START+900000),'next-bar',START+900000);assert.equal(state.pairs.length,2);
  assert.deepEqual(state.pairs.map(p=>[p.baseline.signals[0].status,p.candidate.signals[0].status]),[['pending','pending'],['pending','pending']]);
});
test('same live samples drive both legs; 8h exit differs from 24h without retroactive fills',()=>{
  const state=Comparison.create(START);Comparison.register(state,selected(),'first',START);
  Comparison.observe(state,observation(START+1000),START+1000);Comparison.observe(state,observation(START+3000),START+3000);
  const pair=state.pairs[0];assert.equal(pair.baseline.signals[0].status,'open');assert.equal(pair.candidate.signals[0].status,'open');
  assert.deepEqual(pair.baseline.events.filter(e=>e.type==='observation'),pair.candidate.events.filter(e=>e.type==='observation'));
  assert.ok(Math.abs(pair.baseline.positions[0].entryPx-pair.candidate.positions[0].entryPx)<1e-10);
  const after8=START+3000+8*3600000;
  Comparison.observe(state,observation(after8),after8);Comparison.observe(state,observation(after8+2000),after8+2000);
  assert.equal(pair.baseline.signals[0].status,'closed');assert.equal(pair.baseline.fills.at(-1).reason,'time');assert.equal(pair.candidate.signals[0].status,'open');
  assert.ok(pair.baseline.signals[0].invalidReasons.includes('observation_gap'));assert.ok(pair.candidate.signals[0].invalidReasons.includes('observation_gap'));
});
test('comparison export replays both policies and rejects source or ledger tampering',()=>{
  const state=Comparison.create(START);Comparison.register(state,selected(),'first',START);
  Comparison.observe(state,observation(START+1000),START+1000);Comparison.observe(state,observation(START+3000),START+3000);
  const data=Comparison.exportState(state),restored=Comparison.importState(data,START+3000);
  assert.deepEqual(Comparison.exportState(restored),data);
  const sourceBad=clone(data);sourceBad.pairs[0].source.plan.stop=1;assert.throws(()=>Comparison.importState(sourceBad,START+3000),/계획/);
  const eventBad=clone(data),ledger=JSON.parse(eventBad.pairs[0].candidate);ledger.events.find(e=>e.type==='entry_fill').data.price=1;eventBad.pairs[0].candidate=JSON.stringify(ledger);assert.throws(()=>Comparison.importState(eventBad,START+3000));
  assert.equal(P.POLICY.holdHours,8);assert.equal(P.VERSION,'hl-paper-v6.1');assert.equal(P.candidateEngine().POLICY.holdHours,24);
  assert.throws(()=>P.importAccount(data.pairs[0].candidate,START+3000),/version/);
});
