'use strict';
const assert=require('node:assert/strict'),C=require('./core.js'),P=require('./paper.js');
const H=3600000,BASE=Date.UTC(2026,0,1,0,1),near=(a,b,msg)=>assert.ok(Math.abs(a-b)<1e-8,`${msg||''}: ${a} != ${b}`);
function book(now,bid=100,ask=100.02,coin='ETH',size=100){return {coin,time:now,receivedAt:now,bids:[{px:bid,sz:size}],asks:[{px:ask,sz:size}]};}
function plan(side='L',now=BASE,coin='ETH'){
  const signal={coin,side,score:6,criteria:Array.from({length:6},()=>({pass:true})),asOf:now,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([k,ms])=>[k,Math.floor(now/ms)*ms-1])),q20:100,o20:side==='L'?99:101,atr1h:.5,szDecimals:3,maxLeverage:20,funding:0,fundingObservedAt:now};
  const b=side==='L'?book(now,100,100.02,coin):book(now,99.98,100,coin),p=C.buildPlan(signal,b,{capital:200,riskPct:.5,maxLeverage:1},now);assert.ok(p.valid,p.reasons.join(','));return p;
}
function observation(a,now,bid,ask,mark,coin='ETH') {return P.onObservation(a,{book:book(now,bid,ask,coin),markPx:mark,oraclePx:mark,contextReceivedAt:now},now);}
function open(side='L',now=BASE){const a=P.createAccount({},now),p=plan(side,now),s=P.register(a,{plan:p,selection:{policyVersion:'test'}},now);const bid=side==='L'?99.96:100.03,ask=side==='L'?99.97:100.04;observation(a,now+1000,bid,ask,100);observation(a,now+3000,bid,ask,100);assert.equal(s.status,'open');return {a,p,s,pos:a.positions[0],now:now+3000};}
function exitAt(a,pos,now,mark,reason,bid=mark-.01,ask=mark+.01){observation(a,now,bid,ask,mark);assert.equal(pos.exitPending.reason,reason);observation(a,now+2000,bid,ask,mark);return now+2000;}
function conservation(a){near(a.cash,a.initial+a.gross-a.fees+a.funding,'cash conservation');near(a.fees,a.fills.reduce((n,f)=>n+f.fee,0),'fee sum');near(a.gross,a.fills.reduce((n,f)=>n+(f.gross||0),0),'gross sum');}
let count=0;function test(name,fn){fn();count++;console.log('ok',name);}
test('fixed 200 USDC policy, explicit time and immutable recommendation snapshot',()=>{
  assert.throws(()=>P.createAccount({capital:400},BASE));assert.throws(()=>P.createAccount({}));
  const a=P.createAccount({},BASE),p=plan(),s=P.register(a,{plan:p,selection:{why:'first'}},BASE);p.entry=1;
  assert.equal(s.plan.entry,100);assert.ok(Object.isFrozen(s.plan));assert.ok(Object.isFrozen(a.events[1].data));
  assert.equal(a.events.filter(e=>e.type==='recommendation').length,1);assert.equal(P.register(a,s.plan,BASE),s);
  assert.throws(()=>P.tick(a,BASE-1));
});
test('delay, fresh opposing touch, all-or-none per-level limit and no stop/TP before entry',()=>{
  const a=P.createAccount({},BASE),p=plan(),s=P.register(a,p,BASE);
  observation(a,BASE+1000,99.97,99.99,100);assert.ok(s.pending);
  observation(a,BASE+2000,99.96,99.97,100);assert.equal(a.positions.length,0,'latency enforced');
  const b=book(BASE+3000,99.96,99.97);b.asks=[{px:99.97,sz:p.qty-.001},{px:100.01,sz:100}];
  P.onObservation(a,{book:b,markPx:100,oraclePx:100,contextReceivedAt:b.time},b.time);assert.equal(a.positions.length,0,'a tiny depth level above limit cannot hide in VWAP');
  observation(a,BASE+5000,99.96,99.97,100);assert.equal(s.status,'open');assert.ok(a.positions[0].entryPx<=p.entry);
  const a2=P.createAccount({},BASE),s2=P.register(a2,plan(),BASE);observation(a2,BASE+1000,98,98.01,98);assert.equal(s2.status,'unfilled');assert.equal(a2.fills.length,0);
  assert.equal(P.depth(book(BASE,99.96,99.97,'ETH',.01),'buy',1,2,100),null,'insufficient depth is no fill');
});
test('one capital slot; distinct recommendations are recorded skipped, episode de-dup survives reload',()=>{
  const {a,s}=open(),p2=plan('S',BASE,'BTC'),s2=P.register(a,p2,BASE+3000);
  assert.equal(s2.status,'skipped');assert.equal(s2.reason,'capital_busy');assert.equal(a.signals.length,2);assert.equal(P.register(a,s.plan,BASE+3000),s);
  const imported=P.importAccount(P.exportAccount(a),BASE+4000);assert.equal(imported.signals.length,2);assert.equal(P.register(imported,s.plan,BASE+4000).id,s.id);assert.equal(imported.events.filter(e=>e.type==='recommendation').length,2);
});
for(const side of ['L','S'])test(`${side}: half TP1, fixed break-even stop, TP2 and exact money conservation`,()=>{
  const {a,p,s,pos}=open(side);const sign=side==='L'?1:-1;
  const t=exitAt(a,pos,BASE+6000,p.tp1+sign*.05,'tp1');assert.equal(s.status,'partial');near(pos.remaining,s.executionPlan.rest);assert.equal(pos.stop,p.breakEvenStop);assert.equal(pos.tp1Done,true);
  exitAt(a,pos,t+3000,p.tp2+sign*.05,'tp2');assert.equal(s.status,'closed');assert.equal(pos.remaining,0);conservation(a);
  const out=P.summary(a,t+5000);assert.equal(out.closedConfirmed,1);assert.equal(out.closedProvisional,0);near(out.realized,pos.gross-pos.fees);near(out.outcomes[0].netR,out.realized/s.executionPlan.estimatedLoss);assert.equal(out.unrealized,0);
});
test('mark triggers differ from quotes; actual stop fill is later VWAP with fee/slippage',()=>{
  const {a,p,pos}=open();observation(a,BASE+6000,p.stop-.1,p.stop-.08,p.stop+.1);assert.equal(pos.exitPending,null,'low bid alone is no mark stop');
  observation(a,BASE+8000,p.stop+.05,p.stop+.07,p.stop-.01);assert.equal(pos.exitPending.reason,'stop');
  const time=BASE+10000,b=book(time,p.stop-.4,p.stop-.38);b.bids=[{px:p.stop-.4,sz:.1},{px:p.stop-.5,sz:100}];
  P.onObservation(a,{book:b,markPx:p.stop-.4,oraclePx:p.stop-.4,contextReceivedAt:time},time);
  assert.ok(pos.closedAt);assert.ok(a.fills[1].price<p.stop-.4);conservation(a);assert.notEqual(a.fills[1].time,BASE+8000);
});
test('resizing only reduces quantity and respects risk/one-times post-entry liquidation equity',()=>{
  const {a,pos}=open();exitAt(a,pos,BASE+6000,pos.stop-.1,'stop');
  const now=BASE+9000,p=plan('S',now,'BTC'),s=P.register(a,p,now);assert.ok(s.executionPlan.qty<=p.qty);assert.ok(s.executionPlan.estimatedLoss<=a.cash*.005+1e-9);assert.equal(s.executionPlan.entry,p.entry);assert.equal(s.executionPlan.stop,p.stop);assert.equal(s.executionPlan.tp2,p.tp2);assert.equal(s.executionPlan.breakEvenStop,p.breakEvenStop);
  observation(a,now+1000,100.03,100.04,100,'BTC');observation(a,now+3000,100.03,100.04,100,'BTC');assert.equal(s.status,'open');
  const v=P.summary(a,now+3000);assert.ok(v.grossExposure<=v.equity+1e-8);conservation(a);
});
test('new same-coin episode starts with its own observation clock',()=>{
  const {a,pos}=open();exitAt(a,pos,BASE+6000,pos.stop-.1,'stop');const next=BASE+16*60000,s=P.register(a,plan('L',next),next);
  assert.equal(s.status,'pending');observation(a,next+1000,99.96,99.97,100);observation(a,next+3000,99.96,99.97,100);assert.equal(s.status,'open');assert.deepEqual(s.invalidReasons,[]);
});
test('30 second/quarter-hour expiry and pending gap never fabricate a fill',()=>{
  const a=P.createAccount({},BASE),s=P.register(a,plan(),BASE);P.tick(a,BASE+20001);assert.equal(s.status,'observation_gap');
  const t=BASE+21000,p=plan('L',t,'BTC'),s2=P.register(a,p,t);assert.equal(s2.status,'pending','unrelated future episode is allowed');
  observation(a,t+10000,100,100.02,100,'BTC');observation(a,t+20000,100,100.02,100,'BTC');P.tick(a,t+30000);assert.equal(s2.status,'unfilled');assert.equal(a.fills.length,0);
  const q=Date.UTC(2026,0,1,0,14,50),a2=P.createAccount({},q),s3=P.register(a2,plan('L',q),q);assert.equal(s3.expiresAt,q+10000);P.tick(a2,q+10000);assert.equal(s3.status,'unfilled');
});
test('open observation gap remains provisional even after observed close; time limit uses entry time',()=>{
  const {a,p,s,pos}=open();const deadline=pos.openedAt+8*H;P.tick(a,deadline);assert.equal(a.fills.length,1,'time passing cannot execute');
  observation(a,deadline+1000,100,100.02,100);assert.equal(pos.exitPending.reason,'time');observation(a,deadline+3000,99.9,99.92,99.91);assert.equal(s.status,'closed');assert.equal(pos.closedAt,deadline+3000);assert.ok(s.invalidReasons.includes('observation_gap'));
  const r=P.summary(a,deadline+3000);assert.equal(r.closedConfirmed,0);assert.equal(r.closedProvisional,1);assert.ok(r.fundingUnknown>=8);assert.equal(r.net,null);assert.equal(r.netStatus,'funding_unknown');conservation(a);
});
test('funding uses held quantity before hour, signed cash, actual history+near oracle, once only',()=>{
  const start=Date.UTC(2026,0,1,0,59,50),{a,pos}=open('L',start),hour=Math.ceil(start/H)*H;
  observation(a,hour+100,100,100.02,100);assert.equal(Object.keys(a.unresolvedFunding).length,1);
  const row={coin:'ETH',time:hour,fundingRate:'0.001',observedAt:hour+200,historyRawTime:hour+76};
  assert.equal(P.applyFunding(a,{...row,fundingRate:null},{price:100,time:hour,kind:'near_boundary_observation'},hour+300),false,'missing rate cannot become zero');
  assert.equal(P.applyFunding(a,row,null,hour+400),false);assert.equal(P.applyFunding(a,row,{price:100,time:hour-6000,kind:'near_boundary_observation'},hour+500),false);
  assert.equal(P.applyFunding(a,row,{price:100,time:hour-1000,kind:'near_boundary_observation'},hour+600),true);near(a.funding,-pos.qty*.1);assert.equal(Object.keys(a.unresolvedFunding).length,0);assert.ok(Object.values(a.fundingRows)[0].amountEstimated);
  assert.equal(Object.values(a.fundingRows)[0].historyRawTime,hour+76,'raw public funding timestamp retained');
  const cash=a.cash;assert.equal(P.applyFunding(a,row,{price:100,time:hour,kind:'near_boundary_observation'},hour+700),false);near(a.cash,cash);assert.equal(P.summary(a,hour+700).netStatus,'estimated_funding');conservation(a);
  const short=open('S',start);observation(short.a,hour+100,100,100.02,100);P.applyFunding(short.a,row,{price:100,time:hour,kind:'near_boundary_observation'},hour+200);assert.ok(short.a.funding>0);conservation(short.a);
});
test('funding after TP1 uses remaining size; boundary fills use strict pre-hour holdings',()=>{
  const start=Date.UTC(2026,0,1,0,59,40),{a,p,pos}=open('L',start),hour=Math.ceil(start/H)*H;
  exitAt(a,pos,start+6000,p.tp1+.05,'tp1');observation(a,hour,101,101.02,101);const due=Object.values(a.unresolvedFunding)[0];near(due.qty,pos.remaining);
  const row={coin:'ETH',time:hour,fundingRate:.001};P.applyFunding(a,row,{price:101,time:hour,kind:'near_boundary_observation'},hour+1000);near(a.funding,-pos.remaining*101*.001);
  const t=hour-3000,b=P.createAccount({},t),s=P.register(b,plan('L',t),t);observation(b,hour-2000,99.96,99.97,100);observation(b,hour,99.96,99.97,100);assert.equal(s.status,'unfilled','hourly boundary also expires at next completed 15m bar');assert.equal(Object.keys(b.unresolvedFunding).length,0);
  const edge=open('L',hour-10000);observation(edge.a,hour-2000,edge.p.stop-.1,edge.p.stop-.08,edge.p.stop-.1);observation(edge.a,hour,edge.p.stop-.1,edge.p.stop-.08,edge.p.stop-.1);assert.ok(edge.pos.closedAt);near(Object.values(edge.a.unresolvedFunding)[0].qty,edge.pos.qty,'exit at boundary is excluded from strict prior fills, so position held before boundary pays');
});
test('closed funding-unknown episodes block new allocation until estimated amount resolves',()=>{
  const start=Date.UTC(2026,0,1,0,59,50),{a,p,pos}=open('L',start),hour=Math.ceil(start/H)*H;
  exitAt(a,pos,hour+1000,p.stop-.01,'stop');assert.ok(pos.closedAt);assert.equal(P.summary(a,hour+3000).outcomes[0].status,'funding_unknown');
  const s=P.register(a,plan('L',hour+4000,'BTC'),hour+4000);assert.equal(s.reason,'funding_unknown');P.applyFunding(a,{coin:'ETH',time:hour,fundingRate:0},{price:100,time:hour,kind:'near_boundary_observation'},hour+5000);
  const r=P.summary(a,hour+5000);assert.equal(r.closedConfirmed,0);assert.equal(r.closedProvisional,1);assert.equal(r.winRate,null);assert.equal(r.netStatus,'estimated_funding');assert.ok(r.outcomes[0].reasons.includes('funding_estimated'));
});
test('import replays money, rejects bad order/version/private fields/mutated fills',()=>{
  const {a,p,pos}=open();exitAt(a,pos,BASE+6000,p.tp2+.1,'tp1');exitAt(a,pos,BASE+10000,p.tp2+.1,'tp2');const out=P.exportAccount(a),copy=P.importAccount(out,BASE+12000);near(copy.cash,a.cash);near(copy.highWater,a.highWater);near(copy.maxDrawdown,a.maxDrawdown);assert.equal(P.exportAccount(copy),out);
  const bad=JSON.parse(out);bad.version='old';assert.throws(()=>P.importAccount(JSON.stringify(bad),BASE+12000));bad.version=P.VERSION;bad.events[1].seq=99;assert.throws(()=>P.importAccount(JSON.stringify(bad),BASE+12000));
  const tamper=JSON.parse(out);tamper.events.find(e=>e.type==='entry_fill').data.price=1;assert.throws(()=>P.importAccount(JSON.stringify(tamper),BASE+12000));
  const expiry=JSON.parse(out);expiry.events.find(e=>e.type==='recommendation').data.expiresAt+=1;assert.throws(()=>P.importAccount(JSON.stringify(expiry),BASE+12000));
  const secret=JSON.parse(out);secret.events[0].data.token='forbidden';assert.throws(()=>P.importAccount(JSON.stringify(secret),BASE+12000));
  const reordered=JSON.parse(out);[reordered.events[2],reordered.events[3]]=[reordered.events[3],reordered.events[2]];assert.throws(()=>P.importAccount(JSON.stringify(reordered),BASE+12000));
});
test('quote-proxy fallback explicitly contaminates observed outcomes',()=>{
  const {a,p,pos}=open();P.onBook(a,book(BASE+6000,p.tp1+.1,p.tp1+.12),BASE+6000);assert.ok(a.signals[0].invalidReasons.includes('observed_quote_proxy'));assert.equal(pos.exitPending.reason,'tp1');
  P.onBook(a,book(BASE+8000,p.tp1+.1,p.tp1+.12),BASE+8000);assert.ok(pos.remaining<pos.qty);assert.ok(P.summary(a,BASE+8000).quality.incomplete);
});
test('replay independently detects deleted gap/funding events after malicious resequencing',()=>{
  const {a,p,pos}=open();exitAt(a,pos,BASE+30000,p.stop-.01,'stop');const gap=JSON.parse(P.exportAccount(a));gap.events=gap.events.filter(e=>e.type!=='observation_gap');gap.events.forEach((e,i)=>e.seq=i+1);assert.throws(()=>P.importAccount(JSON.stringify(gap),BASE+32000),/gap/);
  const start=Date.UTC(2026,0,1,0,59,50),f=open('L',start),hour=Math.ceil(start/H)*H;observation(f.a,hour+100,100,100.02,100);const funding=JSON.parse(P.exportAccount(f.a));funding.events=funding.events.filter(e=>e.type!=='funding_due');funding.events.forEach((e,i)=>e.seq=i+1);assert.throws(()=>P.importAccount(JSON.stringify(funding),hour+100),/funding/);
});
console.log(`${count} paper-engine tests passed`);
