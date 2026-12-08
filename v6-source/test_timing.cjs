'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),S=require('./selection.js'),T=require('./timing.js');
const M=60000,Q=15*M,NOW=Date.UTC(2026,11,8,12,7,10),clone=x=>JSON.parse(JSON.stringify(x));
const risk=()=>({available:true,blockedSides:[],until:{L:0,S:0}});
function bars(ms,count,at=NOW,dir=1,coin='TEST'){
  const end=Math.floor(at/ms)*ms;
  return Array.from({length:count},(_,i)=>{const c=100+dir*i*.1;return {t:end-(count-i)*ms,T:end-(count-i-1)*ms-1,o:c,h:c+.02,l:c-.02,c,v:1,s:coin};});
}
function frames(side='L',at=NOW,coin='TEST'){
  const d=side==='L'?1:-1;
  return {coin,side,asOf:at,coinRows:bars(M,31,at,d,coin),btcRows:bars(M,31,at,d,'BTC'),quarterRows:bars(Q,2,at,d,coin),risk:risk()};
}
function candidate(coin,side='L',distance=.02,at=NOW){
  const signal={coin,side,score:6,criteria:Array.from({length:6},()=>({pass:true})),asOf:at,closedAt:Math.floor(at/Q)*Q-1,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(at/ms)*ms-1])),q20:100,o20:side==='L'?99.8:100.2,atr1h:1,szDecimals:2,maxLeverage:10,funding:0,fundingObservedAt:at};
  const book={coin,time:at,receivedAt:at,bids:[{px:side==='L'?100+distance-.02:100+distance,sz:100}],asks:[{px:side==='L'?100+distance:100+distance+.02,sz:100}]};
  const plan=C.buildPlan(signal,book,{},at);assert.equal(plan.valid,true,plan.reasons.join(';'));
  const x={signal,plan,volume24h:1e8,timing:T.assess(frames(side,at,coin))};assert.equal(S.inspect(x,at).reasons.length,0);return x;
}
test('31 latest complete one-minute bars compute exact5/30 returns with frozen evidence',()=>{
  const rows=bars(M,31),before=clone(rows),x=T.momentum(rows,NOW);
  assert.equal(x.status,'known');assert.equal(x.r5,103/102.5-1);assert.equal(x.r30,103/100-1);assert.equal(x.closedAt,Math.floor(NOW/M)*M-1);
  assert.deepEqual(rows,before);assert.equal(Object.isFrozen(rows),false);assert.equal(Object.isFrozen(x.rows[0]),true);
});
test('unfinished and future extreme OHLC never alter features; exclusive end timestamps canonicalize',()=>{
  const rows=bars(M,31),future={t:Math.floor(NOW/M)*M,T:0,o:null,h:Infinity,l:-1,c:1e100},x=T.momentum(rows,NOW);
  assert.deepEqual(T.momentum([...rows,future],NOW),x);
  assert.deepEqual(T.momentum(rows.map(r=>({...r,T:r.T+1})),NOW),x);
});
test('stale, missing, invalid price, conflicting duplicates and short history fail closed',()=>{
  const rows=bars(M,31);
  for(const input of [rows.slice(0,-1),rows.filter((_,i)=>i!==10),rows.slice(1),null,[...rows,{...rows[10],c:999,h:1000}],rows.map((r,i)=>i===7?{...r,c:NaN}:r),rows.map((r,i)=>i===7?{...r,T:r.T-1}:r)])assert.equal(T.momentum(input,NOW).status,'unknown');
  assert.equal(T.momentum(rows,NOW+M).status,'unknown');
  assert.equal(T.momentum(rows,NaN).status,'unknown');
  assert.equal(T.momentum([...rows,clone(rows[0])],NOW).status,'known');
});
for(const side of ['L','S'])test(`${side}: own and BTC momentum plus strict previousbar break are eligible`,()=>{
  const x=T.assess(frames(side));assert.equal(x.status,'eligible',x.reasons.join(';'));assert.equal(x.probability,null);assert.equal(x.evidence.confirmation.pass,true);
  const f=frames(side);f.quarterRows[1].c=side==='L'?f.quarterRows[0].h:f.quarterRows[0].l;f.quarterRows[1].h=Math.max(f.quarterRows[1].h,f.quarterRows[1].c);f.quarterRows[1].l=Math.min(f.quarterRows[1].l,f.quarterRows[1].c);
  assert.equal(T.assess(f).status,'blocked','equality is not a breakout');
});
test('BTC rebound, coin rebound and flat returns reject shorts despite original six gates',()=>{
  for(const which of ['btcRows','coinRows']){const f=frames('S');f[which]=bars(M,31,NOW,1,which==='btcRows'?'BTC':'TEST');assert.equal(T.assess(f).status,'blocked');}
  const flat=frames('S');flat.coinRows=bars(M,31,NOW,0);assert.equal(T.assess(flat).status,'blocked');
});
test('a fresh5-minute rebound blocks shorts even while30-minute return remains negative',()=>{
  for(const key of ['coinRows','btcRows']){
    const f=frames('S'),row=f[key].at(-1),c=f[key].at(-6).c+.2;
    Object.assign(row,{o:c,c,h:c+.02,l:c-.02});
    const m=T.momentum(f[key],NOW);assert.ok(m.r5>0&&m.r30<0);assert.equal(T.assess(f).status,'blocked');
  }
});
test('confirmation ignores unfinished future prices and requires two latest contiguous complete bars',()=>{
  const q=bars(Q,2),expected=T.confirmation(q,'L',NOW),future={t:Math.floor(NOW/Q)*Q,T:0,c:Infinity};
  assert.deepEqual(T.confirmation([...q,future],'L',NOW),expected);
  assert.equal(T.confirmation(q.slice(0,1),'L',NOW).status,'unknown');
  assert.equal(T.confirmation(q,'L',Math.floor(NOW/Q)*Q+Q).status,'unknown');
});
test('unknown current risk, missing data, mismatched coin and new minute cannot authorize entry',()=>{
  for(const patch of [{risk:undefined},{risk:{available:false}},{risk:{available:true,blockedSides:['BAD'],until:{}}},{btcRows:[]},{coinRows:bars(M,31,NOW,1,'OTHER')},{now:NOW+M},{now:NOW-1},{asOf:null}])assert.equal(T.assess({...frames(),...patch}).status,'unknown');
  const f=frames();f.risk.until.L=NOW+1;assert.equal(T.assess(f).status,'blocked');
});
test('lower eligible candidate replaces blocked oldtop while baseline choice is retained',()=>{
  const oldTop=candidate('A','L',.01),next=candidate('B','L',.03);oldTop.timing=T.assess({...frames('L',NOW,'A'),btcRows:bars(M,31,NOW,-1,'BTC')});
  const before=clone([oldTop,next]),x=T.rank([oldTop,next],NOW,{risk:risk()});
  assert.equal(x.baselineSelected.plan.coin,'A');assert.equal(x.selected.plan.coin,'B');assert.equal(x.excluded.length,1);assert.deepEqual([oldTop,next],before);
});
test('selection checks CURRENT cooldown and never trusts a frozen eligible label',()=>{
  const x=candidate('A'),newRisk=risk();newRisk.until.L=NOW+10000;
  assert.equal(x.timing.status,'eligible');assert.equal(T.rank([x],NOW,{risk:newRisk}).selected,null);
  assert.equal(T.rank([x],NOW,{risk:{...risk(),blockedSides:['L']}}).selected,null);
  assert.equal(T.rank([x],NOW).selected,null,'missing current risk is unknown');
  const forged={...x,timing:{...x.timing,status:'eligible',evidence:{}}};assert.equal(T.rank([forged],NOW,{risk:risk()}).selected,null);
  const expired={...x,timing:T.assess({...frames('L',NOW,'A'),risk:newRisk})};assert.equal(expired.timing.status,'blocked');
  assert.equal(T.rank([expired],NOW,{risk:risk()}).selected.plan.coin,'A','updated risk snapshot can clear old risk veto');
});
test('stale timing, base quotes, missing linkage and unconfirmed patterns cannot rank',()=>{
  const x=candidate('A');
  assert.equal(T.rank([x],NOW+M,{risk:risk()}).selected,null);
  assert.equal(T.rank([x],NOW+3000,{risk:risk()}).selected,null,'original quote freshness still applies');
  const missing={...x};delete missing.timing;assert.equal(T.rank([missing],NOW,{risk:risk()}).selected,null);
  assert.equal(T.rank([{...x,timing:{...x.timing,coin:'OTHER'}}],NOW,{risk:risk()}).selected,null);
  const y=candidate('B');y.timing=T.assess({...frames('L',NOW,'B'),quarterRows:bars(Q,2,NOW,0,'B')});assert.equal(T.rank([y],NOW,{risk:risk()}).selected,null);
});
test('ready-first is explicit and differs from original pure proximity order',()=>{
  const near=candidate('A','S',.001),ready=candidate('B','S',0);
  // A valid executable bid above its frozen entry is ready, although further away.
  ready.plan.entry=99.99;ready.plan.signal.q20=99.99;ready.signal=ready.plan.signal;
  const old=S.rankCandidates([near,ready],NOW),x=T.rank([near,ready],NOW,{risk:risk()});
  assert.equal(old.selected.plan.coin,'A');assert.equal(x.selected.plan.coin,'B');assert.equal(x.selected.selection.ready,true);
});
test('UMD exposes browser API and protocol does not claim a probability or OI/flow signal',()=>{
  const fs=require('node:fs'),vm=require('node:vm'),ctx={HLCore:C,HLSelection:S};vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname,'timing.js'),'utf8'),ctx);
  assert.equal(ctx.HLTiming.POLICY.id,T.POLICY.id);assert.equal(T.POLICY.ordersEnabled,false);assert.equal(T.POLICY.probability,null);assert.equal(Object.isFrozen(T.POLICY.returnLookbacks),true);
});
