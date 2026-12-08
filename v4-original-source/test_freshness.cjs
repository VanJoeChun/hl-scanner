'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),S=require('./selection.js');
const before=Date.UTC(2026,11,7,12,59),after=Date.UTC(2026,11,7,13,2);
function signal(asOf){return {coin:'X',side:'L',score:6,criteria:Array.from({length:6},(_,i)=>({name:String(i),pass:true})),asOf,closedAt:Math.floor(asOf/9e5)*9e5-1,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(asOf/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:.00001};}
function book(now){return {coin:'X',time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]};}
test('all timeframe boundaries must remain the same, including exact UTC close',()=>{
 assert.equal(C.sameCompletedWindow(before,before+59000),true);
 assert.equal(C.sameCompletedWindow(before,Date.UTC(2026,11,7,13)),false);
 assert.equal(C.sameCompletedWindow(Date.UTC(2026,11,7,23,59),Date.UTC(2026,11,8)),false);
 assert.equal(C.sameCompletedWindow(NaN,after),false);
});
test('fresh quote cannot validate indicators from the prior completed hourly/quarterly window',()=>{
 const s=signal(before);assert.equal(C.signalIsCurrent(s,before),true);assert.equal(C.signalIsCurrent(s,after),false);
 const p=C.buildPlan(s,book(after),C.DEFAULTS,after);
 assert.equal(p.valid,false);assert.ok(p.reasons.includes('최신 완료봉으로 재검증 필요'));
});
test('a newly evaluated signal accepts the actual latest completed closes',()=>{
 const s=signal(after);assert.equal(C.signalIsCurrent(s,after),true);
 const p=C.buildPlan(s,book(after),C.DEFAULTS,after);assert.equal(p.valid,true,p.reasons.join(';'));
 assert.ok(p.stop<p.entry&&p.entry<p.tp1&&p.tp1<p.tp2);assert.ok(p.estimatedLoss<=p.riskBudget);
});
test('selection rechecks a boundary even if plan was valid when constructed',()=>{
 const p=C.buildPlan(signal(before),book(before),C.DEFAULTS,before);assert.equal(p.valid,true);
 p.book=book(after);const result=S.rankCandidates([{plan:p,volume24h:1e8}],after);
 assert.equal(result.selected,null);assert.ok(result.excluded[0].reasons.some(r=>r.includes('완료봉')));
});
test('missing or future timeframe evidence is never called current',()=>{
 assert.equal(C.signalIsCurrent({},after),false);const s=signal(after);delete s.closedTimes['4h'];assert.equal(C.signalIsCurrent(s,after),false);
 const future=signal(after);future.closedTimes['15m']+=9e5;assert.equal(C.signalIsCurrent(future,after),false);
});
