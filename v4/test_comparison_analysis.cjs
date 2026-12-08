'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),P=require('./paper.js'),X=require('./comparison.js'),{analyze,markdown}=require('./analyze_forward.cjs');
const at=Date.UTC(2026,11,7,12,1),book=(time,px)=>({coin:'TEST',time,receivedAt:time,bids:[{px:px-.02,sz:100}],asks:[{px,sz:100}]});
function setup(){
  const signal={coin:'TEST',side:'L',score:6,asOf:at,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(at/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:0};
  const source={signal,plan:C.buildPlan(signal,book(at,100.01),{},at)},comparison=X.create(at);
  X.register(comparison,source,'same-scan',at);
  return {comparison,account:JSON.parse(P.exportAccount(P.createAccount({},at)))};
}
function exported(s,time){return {schema:'hl-forward-export-v1',protocol:{id:'hl-forward-v4-A-001'},exportedAt:time,account:s.account,scans:[],comparison:X.exportState(s.comparison)};}
test('analysis replays paired shadows separately; original single-account equity is not inflated',()=>{
  const s=setup();
  for(const [offset,px] of [[1000,99.97],[3000,99.97],[5000,98.8],[7000,98.8]]){
    const now=at+offset;X.observe(s.comparison,{book:book(now,px),markPx:px,oraclePx:px,contextReceivedAt:now},now);
  }
  const input=exported(s,at+7000),before=JSON.stringify(input),r=analyze(input);
  assert.equal(r.account.equity,200);assert.equal(r.counts.episodes,0);
  assert.equal(r.comparison.counts.pairs,1);assert.equal(r.comparison.counts.cleanMatchedClosed,1);
  assert.equal(r.comparison.pairs[0].scanId,'same-scan');assert.equal(JSON.stringify(input),before);
  const p=r.comparison.pairs[0];assert.equal(r.comparison.cleanMeanDeltaR,p.candidate.netR-p.baseline.netR);
  assert.match(markdown(r),/독립 200 USDC/);
});
test('unfilled, open and gapped pairs cannot become a clean performance comparison',()=>{
  const s=setup(),r=analyze(exported(s,at+60000));
  assert.equal(r.comparison.counts.cleanMatchedClosed,0);assert.equal(r.comparison.cleanMeanDeltaR,null);
});
test('mutated candidate plan fails paired replay validation',()=>{
  const s=setup(),raw=exported(s,at),ledger=JSON.parse(raw.comparison.pairs[0].candidate);
  ledger.events.find(e=>e.type==='recommendation').data.plan.stop=1;
  raw.comparison.pairs[0].candidate=JSON.stringify(ledger);
  assert.throws(()=>analyze(raw));
});
