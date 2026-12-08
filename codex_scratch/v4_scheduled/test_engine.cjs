'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),E=require('./engine.cjs');
const t=Date.UTC(2026,11,7,12),copy=x=>JSON.parse(JSON.stringify(x));
const fakeCore={buildPlan:(s,b,settings)=>({...plan(),signal:copy(s),book:copy(b),settings,stop:98.5,tp1:101.5,tp2:104.5,R:1.5})};
function plan(){return {valid:true,reasons:[],coin:'X',side:'L',entry:100,stop:99.25,tp1:100.75,tp2:102.25,breakEvenStop:100.13,qty:2,half:1,rest:1,estimatedLoss:1.7,riskBudget:10,feeRate:.00045,slippageBps:2,szDecimals:2,settings:{holdHours:8,stopAtr:.75,capital:1000,riskPct:1},signal:{closedAt:t-1,coin:'X',side:'L'},book:{receivedAt:t+60000}};}
function record(at=t+60000){return {id:'scan|'+at,finishedAt:at,selected:{plan:plan()},marketContext:{btcDaily:{closeVsEma50:'down'}}};}
function setup(){const state=E.createState(),episode=E.register(state,record(),fakeCore);return {state,episode};}
const bar=(at,o=100,h=100.2,l=99.9,c=100)=>({t:at,T:at+E.BAR-1,o,h,l,c});
test('one immutable recommendation creates both arms with same first future bar; repeat does not create another',()=>{
  const {state,episode}=setup();assert.equal(episode.arms.current.firstBar,t+E.BAR);assert.equal(episode.arms.candidate.firstBar,t+E.BAR);
  assert.equal(episode.arms.current.plan.entry,episode.arms.candidate.plan.entry);assert.equal(episode.arms.candidate.plan.settings.holdHours,24);assert.equal(episode.arms.candidate.plan.settings.stopAtr,1.5);
  assert.equal(E.register(state,record(t+120000),fakeCore),null);assert.equal(state.episodes.length,1);
});
test('no fill from pre-receipt or unfinished bars; next future completed full bar can fill',()=>{
  const {episode}=setup();E.advance(episode,[bar(t),bar(t+E.BAR)],t+2*E.BAR-1);assert.equal(episode.arms.current.status,'pending');
  E.advance(episode,[bar(t+E.BAR)],t+2*E.BAR);assert.equal(episode.arms.current.status,'open');assert.equal(episode.arms.current.openedAt,t+2*E.BAR);
});
test('adverse slippage must still obey the entry limit; merely touching raw limit is insufficient',()=>{
  const {episode}=setup();E.advance(episode,[bar(t+E.BAR,100.1,100.2,100,100.1)],t+2*E.BAR);assert.equal(episode.arms.current.status,'pending');
  E.advance(episode,[bar(t+2*E.BAR,100.1,100.2,99.97,100.1)],t+3*E.BAR);assert.equal(episode.arms.current.entryPx,100);
});
test('same-bar stop/target collision is stop-first; intrabar entry never wins a favorable target',()=>{
  const {episode}=setup();E.advance(episode,[bar(t+E.BAR,100,103,99,100)],t+2*E.BAR);
  assert.equal(episode.arms.current.status,'closed');assert.equal(episode.arms.current.fills.at(-1).reason,'stop');assert.equal(episode.arms.candidate.status,'open');
  assert.equal(episode.arms.candidate.fills.length,1);
});
test('gap through stop uses adverse open and charges fee/slippage once in the fill price',()=>{
  const {episode}=setup();E.advance(episode,[bar(t+E.BAR)],t+2*E.BAR);
  E.advance(episode,[bar(t+2*E.BAR,98,98.2,97.5,98)],t+3*E.BAR);
  const a=episode.arms.current,fill=a.fills.at(-1);assert.equal(fill.rawPrice,98);assert.equal(fill.price,98*(1-.0002));
  assert.ok(Math.abs(a.gross-2*(fill.price-a.entryPx))<1e-10);assert.ok(Math.abs(a.fees-2*(fill.price+a.entryPx)*.00045)<1e-10);
});
test('entry expires after exactly two eligible full bars, no late fill',()=>{
  const {episode}=setup();E.advance(episode,[bar(t+E.BAR,101,101.2,100.5,101),bar(t+2*E.BAR,101,101.2,100.5,101),bar(t+3*E.BAR)],t+4*E.BAR);
  assert.equal(episode.arms.current.status,'unfilled');assert.equal(episode.arms.current.fills.length,0);
});
test('missing candles are flagged and not bridged; recovering the exact missing bar can resume',()=>{
  const {episode}=setup();E.advance(episode,[bar(t+2*E.BAR)],t+3*E.BAR);assert.equal(episode.arms.current.status,'pending');assert.ok(episode.arms.current.quality.includes('missing_candles'));
  E.advance(episode,[bar(t+E.BAR),bar(t+2*E.BAR)],t+3*E.BAR);assert.equal(episode.arms.current.status,'open');
});
test('same candle is never applied twice after checkpoint restoration',()=>{
  const {episode}=setup();const rows=[bar(t+E.BAR)];E.advance(episode,rows,t+2*E.BAR);const restored=copy(episode),before=JSON.stringify(restored);E.advance(restored,rows,t+3*E.BAR);assert.equal(JSON.stringify(restored),before);
});
test('hourly funding uses residual quantity with actual rate; missing rate remains unknown until recovered',()=>{
  const {episode}=setup();const rows=Array.from({length:4},(_,i)=>bar(t+(i+1)*E.BAR));E.advance(episode,rows,t+5*E.BAR);
  const a=episode.arms.current;assert.equal(a.fundingDues.length,1);assert.equal(a.fundingDues[0].rate,null);assert.equal(a.funding,0);
  E.advance(episode,[],t+6*E.BAR,[{time:t+E.HOUR+76,fundingRate:'0.0001'}]);assert.equal(a.fundingDues[0].historyRawTime,t+E.HOUR+76);assert.equal(a.funding,-.02);
  E.advance(episode,[],t+7*E.BAR,[{time:t+E.HOUR+76,fundingRate:'0.0001'}]);assert.equal(a.funding,-.02);
});
test('independent shadow pairs admit the same recommendations while other positions remain open',()=>{
  const {state,episode}=setup();E.advance(episode,[bar(t+E.BAR)],t+2*E.BAR);const r=record(t+2*E.BAR+60000);r.selected.plan.signal.closedAt=t+2*E.BAR-1;assert.ok(E.register(state,r,fakeCore));assert.equal(state.episodes.length,2);
  const res=E.results(state);assert.equal(res.length,2);assert.equal(res[0].current.provisional,true);assert.ok(res[0].current.quality.includes('OHLC_model_not_observed_fills'));
});
test('hold horizon closes current at 8h while candidate is retained toward24h',()=>{
  const {episode}=setup();const rows=Array.from({length:35},(_,i)=>bar(t+(i+1)*E.BAR));E.advance(episode,rows,t+36*E.BAR);
  assert.equal(episode.arms.current.status,'closed');assert.equal(episode.arms.current.fills.at(-1).reason,'hold_limit');assert.equal(episode.arms.candidate.status,'open');
});
test('short fills and gap-stop impact are symmetric',()=>{
  const r=record(),p=r.selected.plan;p.side=p.signal.side='S';p.stop=100.75;p.tp1=99.25;p.tp2=97.75;p.breakEvenStop=99.87;
  const state=E.createState(),episode=E.register(state,r,{buildPlan:(s,b,settings)=>({...copy(p),settings,stop:101.5,tp1:98.5,tp2:95.5})});
  E.advance(episode,[bar(t+E.BAR)],t+2*E.BAR);assert.equal(episode.arms.current.status,'open');assert.ok(episode.arms.current.entryPx>=p.entry);
  E.advance(episode,[bar(t+2*E.BAR,102,103,101.9,102)],t+3*E.BAR);assert.equal(episode.arms.current.fills.at(-1).price,102*(1+.0002));assert.ok(episode.arms.current.gross<0);
});
test('exit exactly at the hourly boundary owes pre-boundary quantity; closed arm later resolves oracle proxy',()=>{
  const {state,episode}=setup();E.advance(episode,[bar(t+E.BAR),bar(t+2*E.BAR),bar(t+3*E.BAR,98,98.2,97.5,98)],t+E.HOUR);
  const a=episode.arms.current;assert.equal(a.status,'closed');assert.equal(a.closedAt,t+E.HOUR);assert.equal(a.fundingDues[0].qty,2);assert.equal(a.fundingDues[0].oracleProxy,null);
  assert.equal(E.results(state)[0].current.netR,null);assert.equal(typeof E.results(state)[0].current.knownNetR,'number');
  E.advance(episode,[bar(t+E.HOUR,98,98.2,97.5,98)],t+E.HOUR+E.BAR,[{time:t+E.HOUR+76,fundingRate:'0.0001'}]);
  assert.equal(a.status,'closed');assert.equal(a.fundingDues[0].oracleProxy,98);assert.ok(Math.abs(a.funding+2*98*.0001)<1e-12);assert.equal(typeof E.results(state)[0].current.netR,'number');
  E.validateState(state);
});
test('entry assumed exactly at an hour is excluded from that settlement',()=>{
  const state=E.createState(),r=record(t+2*E.BAR+60000),episode=E.register(state,r,fakeCore);
  E.advance(episode,[bar(t+3*E.BAR),bar(t+E.HOUR)],t+E.HOUR+E.BAR,[{time:t+E.HOUR,fundingRate:'0.001'}]);
  assert.equal(episode.arms.current.openedAt,t+E.HOUR);assert.equal(episode.arms.current.fundingDues.length,0);assert.equal(episode.arms.current.funding,0);
});
test('TP1 exit at hour owes original quantity at that hour, then remaining quantity at next hour',()=>{
  const {episode}=setup();const rows=[bar(t+E.BAR),bar(t+2*E.BAR),bar(t+3*E.BAR,100.3,100.8,100.2,100.5),...Array.from({length:5},(_,i)=>bar(t+E.HOUR+i*E.BAR,100.4,100.6,100.3,100.5))];
  E.advance(episode,rows,t+2*E.HOUR+E.BAR,[{time:t+E.HOUR,fundingRate:'0.0001'},{time:t+2*E.HOUR,fundingRate:'0.0001'}]);
  const a=episode.arms.current;assert.equal(a.status,'partial');assert.equal(a.fundingDues[0].qty,2);assert.equal(a.fundingDues[1].qty,1);
});
test('null, blank and boolean rates never resolve an unknown funding debit as zero',()=>{
  const {episode}=setup();E.advance(episode,Array.from({length:4},(_,i)=>bar(t+(i+1)*E.BAR)),t+5*E.BAR);
  for(const rate of [null,undefined,'',' ',false,true])E.advance(episode,[],t+6*E.BAR,[{time:t+E.HOUR,fundingRate:rate}]);
  assert.equal(episode.arms.current.fundingDues[0].rate,null);E.advance(episode,[],t+6*E.BAR,[{time:t+E.HOUR,fundingRate:'0'}]);assert.equal(episode.arms.current.fundingDues[0].rate,0);
});
test('short gap entry exceeding1x capital is rejected before any fill; recommendation remains unchanged',()=>{
  const r=record(),p=r.selected.plan;p.side=p.signal.side='S';p.stop=100.75;p.tp1=99.25;p.tp2=97.75;p.breakEvenStop=99.87;p.qty=1.99;p.half=.99;p.rest=1;p.settings.capital=200;p.riskBudget=1;
  const state=E.createState(),episode=E.register(state,r,{buildPlan:()=>copy(p)}),original=JSON.stringify(episode.arms.current.plan);
  E.advance(episode,[bar(t+E.BAR,100.6,100.7,100.5,100.6)],t+2*E.BAR);
  assert.equal(episode.arms.current.status,'unfilled');assert.equal(episode.arms.current.fills.length,0);assert.match(episode.arms.current.reasons[0],/gap_fill/);assert.equal(JSON.stringify(episode.arms.current.plan),original);
});
test('checkpoint fill projections reject changed cashflows, missing keys and non-finite fields',()=>{
  const {state,episode}=setup();E.advance(episode,[bar(t+E.BAR),bar(t+2*E.BAR,98,98.2,97.5,98)],t+3*E.BAR);E.validateState(state);
  for(const mutate of [s=>s.episodes[0].arms.current.fees+=1,s=>s.keys.pop(),s=>s.episodes[0].arms.current.fills[0].qty=Infinity,s=>s.episodes[0].arms.current.gross+=1]){const damaged=copy(state);mutate(damaged);assert.throws(()=>E.validateState(damaged),/Corrupt checkpoint/);}
});
