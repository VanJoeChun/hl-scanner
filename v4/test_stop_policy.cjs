'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js');
// Fixed pre-change plans captured before extending the stop policy (no network).
const oldPlans=require('./BASELINE_PLAN_FIXTURE.json');
const now=Date.UTC(2026,11,7,12,1);
function input(side='L',o20=side==='L'?99.8:100.2){
  const signal={coin:'TEST',side,score:6,q20:100,o20,atr1h:.5,szDecimals:2,maxLeverage:10,funding:0,asOf:now};
  const book={coin:'TEST',time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]};
  return {signal,book};
}
for(const side of ['L','S'])test(`${side}: existing default numerical plans stay identical; candidate keeps entry and widens risk`,()=>{
  const {signal,book}=input(side),before=oldPlans[side],baseline=C.buildPlan(signal,book,{},now),candidate=C.buildPlan(signal,book,{stopAtr:1.5,holdHours:24},now);
  assert.equal(baseline.valid,true,baseline.reasons.join(','));assert.equal(candidate.valid,true,candidate.reasons.join(','));
  const previousSettings={...baseline.settings};delete previousSettings.stopAtr;
  assert.deepEqual({...baseline,settings:previousSettings},before);
  assert.equal(baseline.settings.stopAtr,.75);assert.equal(candidate.settings.stopAtr,1.5);
  assert.equal(candidate.entry,baseline.entry);assert.ok(candidate.R>baseline.R);assert.ok(candidate.qty<baseline.qty);
  assert.equal(candidate.settings.holdHours,24);assert.equal(baseline.settings.holdHours,8);
  assert.deepEqual(candidate.signal,baseline.signal);assert.deepEqual(candidate.book,baseline.book);
});
test('EMA20 anchor and buffer can dominate both ATR stops; labels must not imply exact ATR distance',()=>{
  const {signal,book}=input('L',98),a=C.buildPlan(signal,book,{},now),b=C.buildPlan(signal,book,{stopAtr:1.5,holdHours:24},now);
  assert.equal(a.stop,b.stop);assert.ok(a.R>1.5*signal.atr1h);
});
test('invalid candidate multiplier cannot generate a plan',()=>{
  const {signal,book}=input();
  for(const stopAtr of [0,-1,NaN,Infinity,11])assert.equal(C.buildPlan(signal,book,{stopAtr},now).valid,false);
});
