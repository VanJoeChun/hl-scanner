'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const C=require('./core.js');
const S=require('./selection.js');

// Reuse the shipped UI's offline DOM/clock adapter without changing or running its existing tests.
const adapterSource=fs.readFileSync(path.join(__dirname,'test_app.cjs'),'utf8');
const prefix=adapterSource.slice(0,adapterSource.indexOf("for(const [demo,side]"));
assert.ok(prefix.length>0,'Existing offline adapter must be available');
const virtualPath=path.join(__dirname,'__freshness_adapter_virtual.cjs'),adapter=new Module(virtualPath,module);
adapter.filename=virtualPath;adapter.paths=Module._nodeModulePaths(__dirname);
adapter._compile(prefix+'\nmodule.exports={harness,fixture};\n',virtualPath);
const {harness,fixture}=adapter.exports;
const nearBoundary=h=>h.advance(49*60*1000); // Adapter starts at 12:10; begin at 12:59 UTC.
const countMeta=h=>h.requests.filter(r=>r.body.type==='metaAndAssetCtxs').length;

test('slow initial metadata establishes its completed-bar cutoff after receipt',async()=>{
  let calls=0,h;
  h=harness({fetcher:(req,now)=>{
    if(req.type==='metaAndAssetCtxs'&&++calls===1)h.advance(3*60*1000);
    return fixture(req,now);
  }});
  nearBoundary(h);await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'selected');assert.equal(r.screeningPasses.length,1);assert.equal(countMeta(h),2);
  assert.ok(r.asOf-r.startedAt>=3*60*1000);assert.ok(C.signalIsCurrent(r.selected.plan.signal,r.finishedAt));
});

test('crossing a completed-bar boundary before final metadata reruns the entire universe',async()=>{
  let calls=0,h;
  h=harness({fetcher:(req,now)=>{
    if(req.type==='metaAndAssetCtxs'&&++calls===2)h.advance(3*60*1000);
    return fixture(req,now);
  }});
  nearBoundary(h);await h.click('scan');const r=h.history()[0],passes=r.screeningPasses;
  assert.equal(r.status,'selected');assert.equal(passes.length,2);assert.equal(countMeta(h),3);
  assert.equal(passes[0].restartReason,'completed_window_changed');assert.equal(passes[0].rows.length,2);
  assert.equal(r.asOf,passes[1].asOf);assert.deepEqual(r.rows,passes[1].rows);assert.equal(r.rows.length,2);
  assert.ok(C.signalIsCurrent(r.selected.plan.signal,r.finishedAt));
  assert.ok(r.cache.deltaFetches>0,'Boundary rescreen should incrementally refresh cached completed bars');
  assert.ok(r.finishedAt-r.startedAt>=3*60*1000,'Elapsed time must cover all screening passes');
});

test('coins falling below the final volume threshold are removed and never recommended',async()=>{
  let calls=0;
  const h=harness({fetcher:(req,now)=>{
    const value=fixture(req,now);
    if(req.type==='metaAndAssetCtxs'&&++calls>=2)for(const ctx of value[1])ctx.dayNtlVlm='1000';
    return value;
  }});
  await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'no_eligible');assert.equal(r.selected,null);assert.equal(r.scopeCount,0);assert.deepEqual(r.rows,[]);
  assert.equal(r.screeningPasses.length,2);assert.equal(r.screeningPasses[0].restartReason,'eligible_membership_changed');
  assert.equal(h.requests.filter(x=>x.body.type==='l2Book').length,0);
});

test('newly volume-qualified coins join a whole-universe rescreen before ranking',async()=>{
  let calls=0;
  const h=harness({fetcher:(req,now)=>{
    const value=fixture(req,now);
    if(req.type==='metaAndAssetCtxs'){
      calls++;value[0].universe.push({name:'GAMMA',szDecimals:2,maxLeverage:10});
      value[1].push({dayNtlVlm:calls===1?'1000':'30000000',funding:'0.00001'});
    }
    return value;
  }});
  await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'selected');assert.equal(r.screeningPasses.length,2);assert.equal(countMeta(h),3);
  assert.equal(r.screeningPasses[0].scopeCount,2);assert.equal(r.scopeCount,3);assert.equal(r.validCount,3);
  assert.ok(r.rows.some(x=>x.coin==='GAMMA'));assert.ok(r.candidates.some(x=>x.signal.coin==='GAMMA'));
  assert.ok(h.requests.some(x=>x.body.type==='candleSnapshot'&&x.body.req.coin==='GAMMA'));
});

test('a changed top-20 membership replaces the old member even on an empty signal screen',async()=>{
  let calls=0;
  const h=harness({fetcher:(req,now)=>{
    if(req.type==='metaAndAssetCtxs'){
      calls++;
      const universe=Array.from({length:21},(_,i)=>({name:'COIN_'+String(i+1).padStart(2,'0'),szDecimals:2,maxLeverage:10}));
      return [{universe},universe.map((_,i)=>({dayNtlVlm:String(calls>1&&i===20?1e8:50e6-i*1e5),funding:'0.00001'}))];
    }
    if(req.type==='candleSnapshot')return fixture(req,now).map(row=>({...row,o:'100',h:'101',l:'99',c:'100'}));
    throw Error('Empty signal screen must not request quotes');
  }});
  h.elements.universeLimit.value='20';await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'no_match');assert.equal(r.screeningPasses.length,2);assert.equal(countMeta(h),3);
  assert.equal(r.screeningPasses[0].restartReason,'eligible_membership_changed');
  assert.ok(!r.screeningPasses[0].symbols.includes('COIN_21'));assert.ok(r.rows.some(x=>x.coin==='COIN_21'));
  assert.ok(!r.rows.some(x=>x.coin==='COIN_20'));assert.equal(r.scopeCount,20);
});

test('a boundary crossed during final quote retrieval triggers a new full screening pass',async()=>{
  let jumped=false,h;
  h=harness({fetcher:(req,now)=>{
    if(req.type==='l2Book'&&!jumped){jumped=true;h.advance(3*60*1000);return fixture(req,now+3*60*1000);}
    return fixture(req,now);
  }});
  nearBoundary(h);await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'selected');assert.equal(r.screeningPasses.length,2);assert.equal(countMeta(h),4);
  assert.equal(r.screeningPasses[0].restartReason,'completed_window_changed_during_quotes');
  assert.equal(r.screeningPasses[0].candidates.length,2);assert.ok(C.signalIsCurrent(r.selected.plan.signal,r.finishedAt));
  assert.equal(r.asOf,r.screeningPasses[1].asOf);
});

test('three changing screening windows fail closed with an explicit retry result',async()=>{
  let calls=0,h;
  h=harness({fetcher:(req,now)=>{
    if(req.type==='metaAndAssetCtxs'&&++calls>1)h.advance(15*60*1000);
    return fixture(req,now);
  }});
  await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'refresh_required');assert.equal(r.selected,null);assert.equal(r.screeningPasses.length,3);
  assert.equal(r.screeningPasses.at(-1).outcome,'refresh_required');assert.equal(countMeta(h),4);
  assert.ok(r.screeningPasses.every(p=>p.restartReason==='completed_window_changed'));
  assert.match(h.elements.result.innerHTML,/다시 탐색하세요/);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
  assert.equal(h.requests.filter(x=>x.body.type==='l2Book').length,0);
});

test('final metadata supplies current sizing precision and leverage limits',async()=>{
  let calls=0;
  const h=harness({fetcher:(req,now)=>{
    const value=fixture(req,now);
    if(req.type==='metaAndAssetCtxs'&&++calls>1)for(const asset of value[0].universe){asset.szDecimals=3;asset.maxLeverage=2;}
    return value;
  }});
  await h.click('scan');const r=h.history()[0];
  assert.equal(r.status,'selected');assert.equal(r.screeningPasses.length,1);assert.equal(countMeta(h),2);
  assert.equal(r.selected.plan.signal.szDecimals,3);assert.equal(r.selected.plan.signal.maxLeverage,2);
  assert.equal(r.selected.plan.szDecimals,3);assert.match(h.elements.result.innerHTML,/조회 당시 매수 호가/);
  assert.match(h.elements.result.innerHTML,/데이터 시각/);assert.match(h.elements.result.innerHTML,/UTC/);
});

test('expired displayed prices lose their ready state, including on tab return',async()=>{
  const h=harness({fetcher:fixture});await h.click('scan');h.advance(31000);
  for(const handler of h.docEvents.visibilitychange)handler();
  assert.equal(h.elements.pick.className,'card expired');assert.equal(h.elements.pickState.textContent,'조회 결과 만료 · 다시 탐색하세요');
  assert.match(h.elements.freshness.textContent,/30초/);assert.match(h.elements.result.innerHTML,/진입 기준/,'Keep snapshot prices available as expired history');
});

test('a newly completed bar expires a displayed recommendation before the 30-second timer',async()=>{
  const h=harness({fetcher:fixture});h.advance(4*60*1000+50000);await h.click('scan');
  h.advance(11000);h.intervals[0]();
  assert.equal(h.elements.pick.className,'card expired');assert.equal(h.elements.pickState.textContent,'새 봉이 마감되어 재탐색 필요');
  assert.equal(h.elements.freshness.textContent,'새 봉이 마감되어 재탐색 필요');
});

test('a five-second ranking delay cannot initially display an expired executable quote',async()=>{
  let h;const rank=S.rankCandidates;
  S.rankCandidates=(...args)=>{const ranked=rank(...args);h.advance(5000);return ranked;};
  try{
    h=harness({fetcher:fixture});await h.click('scan');const r=h.history()[0],pass=r.screeningPasses.at(-1);
    assert.equal(r.status,'refresh_required');assert.equal(r.selected,null);assert.equal(r.validCount,0);
    assert.equal(pass.outcome,'refresh_required');assert.ok(pass.displayCheck.reasons.includes('최신 호가 확인 필요'));
    assert.ok(r.excluded.some(x=>x.coin===pass.displayCheck.coin&&x.reasons.includes('최신 호가 확인 필요')));
    assert.ok(pass.displayCheck.at-pass.candidates.find(x=>x.signal.coin===pass.displayCheck.coin).plan.book.receivedAt>=5000);
    assert.match(h.elements.result.innerHTML,/다시 탐색하세요/);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
  }finally{S.rankCandidates=rank;}
});
