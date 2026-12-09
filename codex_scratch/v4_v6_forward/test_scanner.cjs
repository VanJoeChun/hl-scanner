'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const fs=require('node:fs'),defaultScanner=path.resolve(__dirname,'../../hl_scanner/v6'),scanner=process.env.HL_COMPARE_SCANNER_DIR?path.resolve(process.env.HL_COMPARE_SCANNER_DIR):fs.existsSync(defaultScanner)?defaultScanner:path.resolve(__dirname,'../../v6-source');
const C=require(path.join(scanner,'core.js')),S=require(path.join(scanner,'selection.js')),T=require(path.join(scanner,'timing.js')),Cache=require(path.join(scanner,'candle_cache.js'));
const {collect,SERVER_RISK_MODE,marketScope}=require('./scanner.cjs');
function bars(body,{down=false,noBreak=false,future=false}={}){
  const {coin,interval,endTime}=body.req,ms=C.intervals[interval],end=Math.floor(endTime/ms)*ms,step=interval==='1d'?(coin==='BTC'?.01:.04):.01,band=interval==='15m'&&!noBreak?.001:.7;
  const rows=Array.from({length:220},(_,i)=>{const c=100+(down?1:-1)*(219-i)*step;return {t:end-(220-i)*ms,T:end-(219-i)*ms-1,o:String(c),h:String(c+band),l:String(c-band),c:String(c),v:'100'};});
  if(future)rows.push({t:end,T:end+ms-1,o:'999',h:'100000',l:'.001',c:'999',v:'1'});return rows;
}
function fixture(body,now){
  if(body.type==='metaAndAssetCtxs')return [{universe:[{name:'ALT',szDecimals:2,maxLeverage:10},{name:'BETA',szDecimals:2,maxLeverage:10}]},[{dayNtlVlm:'10000000',funding:'.00001'},{dayNtlVlm:'20000000',funding:'.00001'}]];
  if(body.type==='candleSnapshot')return bars(body);
  if(body.type==='l2Book'){const mid=body.coin==='ALT'?99.90:99.94;return {coin:body.coin,time:now,levels:[[{px:String(mid-.01),sz:'100'}],[{px:String(mid+.01),sz:'100'}]]};}
  throw Error('unexpected_fixture_request');
}
function harness(custom=fixture,{initial=Date.UTC(2026,11,9,6,10),state={cache:{}},stop=()=>false,reserveError=null}={}){
  let at=initial,sequence=0;const requests=[],reservations=[];
  const request=async(body,options={})=>{const sentAt=at;at+=2;requests.push({body:JSON.parse(JSON.stringify(body)),options});const data=await custom(body,at,{advance:ms=>at+=ms,requests});return {data,sentAt,receivedAt:at,sequence:++sequence};};
  request.reserve=async(weight,priority)=>{reservations.push({weight,priority});if(reserveError)throw Error(reserveError);};
  return {state,requests,reservations,advance:ms=>at+=ms,now:()=>at,run:()=>collect({C,S,T,Cache,state,request,now:()=>at,shouldStop:stop})};
}
test('common scan retains both winners, common short expiry and exact market-only evidence without credentials',async()=>{
  const h=harness(),r=await h.run();assert.equal(r.baselineStatus,'selected');assert.equal(r.candidateStatus,'selected');assert.equal(r.baselineSelected.plan.coin,'ALT');assert.equal(r.candidateSelected.plan.coin,'ALT');assert.equal(r.primaryEligible,true);assert.equal(r.serverManualRisk,SERVER_RISK_MODE);
  assert.equal(r.candidates.length,2);for(const c of r.candidates){assert.ok(c.plan.valid);assert.equal(c.plan.signal.asOf,r.timingAsOf);assert.ok(c.plan.signal.baseAsOf<r.timingAsOf);assert.equal(c.plan.signal.timingExpiresAt,(Math.floor(r.timingAsOf/60000)+1)*60000);assert.ok(c.plan.expiresAt<=c.plan.signal.timingExpiresAt);assert.equal(c.plan.settings.stopAtr,.75);assert.equal(c.plan.settings.holdHours,8);assert.equal(c.timing.probability,null);}
  assert.ok(r.evidenceRequests.length);assert.equal(new Set(h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1m').map(x=>x.body.req.endTime)).size,1);assert.ok(h.requests.every(x=>['metaAndAssetCtxs','candleSnapshot','l2Book'].includes(x.body.type)));
});
test('v6 replaces the original winner when its minute momentum opposes the recommendation, retaining the excluded v4 choice',async()=>{
  const h=harness((b,n)=>b.type==='candleSnapshot'&&b.req.coin==='ALT'&&b.req.interval==='1m'?bars(b,{down:true}):fixture(b,n));const r=await h.run();
  assert.equal(r.baselineSelected.plan.coin,'ALT');assert.equal(r.candidateSelected.plan.coin,'BETA');assert.equal(r.candidateStatus,'selected');assert.ok(r.excluded.some(x=>x.coin==='ALT'&&x.reasons.some(x=>x.includes('종목의'))));
});
test('known bullish BTC veto gives a real wait for all base shorts, not unknown or a fabricated opposite-side coin',async()=>{
  const h=harness((b,n)=>b.type==='candleSnapshot'&&!(b.req.coin==='BTC'&&b.req.interval==='1m')?bars(b,{down:true}):fixture(b,n));const r=await h.run();
  assert.equal(r.baselineStatus,'selected');assert.equal(r.baselineSelected.plan.side,'S');assert.equal(r.candidateStatus,'wait');assert.equal(r.candidateSelected,null);assert.equal(r.primaryEligible,true);assert.ok(r.excluded.some(x=>x.reasons.some(x=>x.includes('BTC의'))));
});
test('quarterly known veto remains wait when coin minute data was deliberately not requested',async()=>{
  const h=harness((b,n)=>b.type==='candleSnapshot'&&b.req.interval==='15m'?bars(b,{noBreak:true}):fixture(b,n));const r=await h.run();
  assert.equal(r.baselineStatus,'selected');assert.equal(r.candidateStatus,'wait');assert.equal(r.candidateSelected,null);assert.equal(r.primaryEligible,true);assert.equal(h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1m'&&x.body.req.coin!=='BTC').length,0);
});
test('missing latest BTC minute evidence is unavailable rather than zero-return wait',async()=>{
  const h=harness((b,n)=>b.type==='candleSnapshot'&&b.req.interval==='1m'&&b.req.coin==='BTC'?[]:fixture(b,n));const r=await h.run();
  assert.equal(r.baselineStatus,'selected');assert.equal(r.candidateStatus,'unavailable');assert.equal(r.candidateSelected,null);assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>x.stage==='intraday'));
});
test('cold base scan may cross minute boundaries while final proof remains common and current',async()=>{
  let advanced=false;const h=harness((b,n,env)=>{if(b.type==='candleSnapshot'&&b.req.interval==='1d'&&!advanced){advanced=true;env.advance(65000);}return fixture(b,h.now());});const r=await h.run();
  assert.equal(r.screeningPasses.length,1);assert.equal(r.candidateStatus,'selected');assert.ok(r.timingAsOf-r.asOf>65000);assert.equal(r.candidateSelected.timing.evidence.coin.closedAt,Math.floor(r.decisionAt/60000)*60000-1);
});
test('minute rollover during final books refreshes only timing and quotes, not the base universe',async()=>{
  let advanced=false;const h=harness((b,n,env)=>{if(b.type==='l2Book'&&!advanced){advanced=true;env.advance(60000);}return fixture(b,h.now());});const r=await h.run();
  assert.equal(r.candidateStatus,'selected');assert.equal(r.screeningPasses.length,1);assert.ok(r.screeningPasses[0].minuteRefreshes>=1);assert.equal(h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1d').length,3);assert.ok(new Set(h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1m').map(x=>Math.floor(x.body.req.endTime/60000))).size>=2);
});
test('base 15m rollover triggers a full rescreen and eligible-membership changes cannot be ignored',async()=>{
  let advanced=false;const h=harness((b,n,env)=>{if(b.type==='l2Book'&&!advanced){advanced=true;env.advance(6*60000);}return fixture(b,h.now());});const r=await h.run();
  assert.equal(r.candidateStatus,'selected');assert.equal(r.screeningPasses.length,2);assert.equal(r.screeningPasses[0].status,'rescreen_after_quotes');
});
test('future unfinished bars cannot change choices, and incomplete base coverage is excluded from primary comparison',async()=>{
  const future=harness((b,n)=>b.type==='candleSnapshot'?bars(b,{future:true}):fixture(b,n));assert.equal((await future.run()).candidateSelected.plan.coin,'ALT');
  const partial=harness((b,n)=>{if(b.type==='candleSnapshot'&&b.req.coin==='ALT'&&b.req.interval==='1d')throw Error('missing_market');return fixture(b,n);});const r=await partial.run();assert.equal(r.baselineSelected.plan.coin,'BETA');assert.equal(r.candidateSelected.plan.coin,'BETA');assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>x.coin==='ALT'));
});
test('stop/deadline and final batch budget failure yield unavailable observations, never forced selections',async()=>{
  const h=harness(fixture,{stop:()=>true});const r=await h.run();assert.equal(r.status,'cancelled');assert.equal(r.baselineStatus,'unavailable');assert.equal(r.candidateStatus,'unavailable');assert.equal(h.requests.length,0);
  const budget=harness(fixture,{reserveError:'public_final_batch_exceeds_budget'}),b=await budget.run();assert.equal(b.status,'failed');assert.equal(b.baselineStatus,'unavailable');assert.equal(b.candidateStatus,'unavailable');assert.equal(b.baselineSelected,null);assert.equal(b.candidateSelected,null);assert.equal(b.primaryEligible,false);assert.ok(b.errors.some(x=>x.error==='public_final_batch_exceeds_budget'));assert.equal(budget.requests.filter(x=>x.body.type==='l2Book').length,0);
  assert.throws(()=>marketScope([{universe:[{name:'X'},{name:'X'}]},[{dayNtlVlm:'1000000'},{dayNtlVlm:'1000000'}]],0),/duplicate/);
});
test('scope defaults to all eligible default markets and an explicit test limit preserves excluded counts',()=>{
  const universe=Array.from({length:35},(_,i)=>({name:'COIN'+i,...(i===34?{isDelisted:true}:{})})),ctx=universe.map((_,i)=>({dayNtlVlm:i===33?'100':'10000000',funding:'.00001'}));
  const all=marketScope([{universe},ctx],0),limited=marketScope([{universe},ctx],20);assert.equal(all.scopeCount,33);assert.equal(all.eligibleCount,33);assert.equal(all.listedCount,34);assert.equal(all.volumeExcludedCount,1);assert.equal(limited.scopeCount,20);assert.equal(limited.limitedCount,13);
});
test('incomplete metadata contexts or unknown listed volume cannot silently remove a market from the common universe',async()=>{
  for(const mutate of [raw=>raw[1].pop(),raw=>raw[1].push({dayNtlVlm:'1'}),raw=>raw[1][0].dayNtlVlm=null,raw=>raw[1][0].dayNtlVlm='',raw=>delete raw[1][0].dayNtlVlm]){
    const h=harness((b,n)=>{const raw=fixture(b,n);if(b.type==='metaAndAssetCtxs')mutate(raw);return raw;}),r=await h.run();
    assert.equal(r.status,'failed');assert.equal(r.baselineStatus,'unavailable');assert.equal(r.candidateStatus,'unavailable');assert.equal(r.baselineSelected,null);assert.equal(r.candidateSelected,null);assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>/context_length|volume_unavailable/.test(x.error)));
  }
});
test('null or blank funding and missing precision are unavailable, while an observed zero funding rate remains valid',async()=>{
  for(const missing of [null,'',undefined]){
    const h=harness((b,n)=>{const raw=fixture(b,n);if(b.type==='metaAndAssetCtxs')for(const c of raw[1])c.funding=missing;return raw;}),r=await h.run();
    assert.equal(r.baselineStatus,'unavailable');assert.equal(r.candidateStatus,'unavailable');assert.equal(r.baselineSelected,null);assert.equal(r.candidateSelected,null);assert.ok(r.errors.some(x=>x.error==='final_funding_unavailable'));
  }
  const badPrecision=harness((b,n)=>{const raw=fixture(b,n);if(b.type==='metaAndAssetCtxs')for(const c of raw[0].universe)c.szDecimals=null;return raw;}),bad=await badPrecision.run();assert.equal(bad.baselineStatus,'unavailable');assert.equal(bad.candidateStatus,'unavailable');assert.ok(bad.errors.some(x=>x.error==='final_market_spec_unavailable'));
  const zero=harness((b,n)=>{const raw=fixture(b,n);if(b.type==='metaAndAssetCtxs')for(const c of raw[1])c.funding='0';return raw;}),r=await zero.run();assert.equal(r.baselineStatus,'selected');assert.equal(r.candidateStatus,'selected');assert.equal(r.baselineSelected.plan.signal.funding,0);assert.equal(r.primaryEligible,true);
});
test('fresh contiguous short full-lookback base history is a known indicator warmup and does not poison valid markets',async()=>{
  for(const [interval,count] of [['1d',100],['1h',43],['15m',92],['4h',149],['1d',1]]){
    const h=harness((b,n)=>b.type==='candleSnapshot'&&b.req.coin==='ALT'&&b.req.interval===interval?fixture(b,n).slice(-count):fixture(b,n)),r=await h.run();
    assert.equal(r.baselineStatus,'selected');assert.equal(r.candidateStatus,'selected');assert.equal(r.baselineSelected.plan.coin,'BETA');assert.equal(r.candidateSelected.plan.coin,'BETA');assert.equal(r.primaryEligible,true);assert.equal(r.errors.length,0);
    const evidence=r.warmupExclusions[0];assert.equal(r.warmupExclusions.length,1);assert.equal(evidence.kind,'indicator_warmup');assert.equal(evidence.coin,'ALT');assert.equal(evidence.interval,interval);assert.equal(evidence.availableBars,count);assert.equal(evidence.requiredBars,150);assert.equal(evidence.rows.length,count);assert.equal(evidence.rawResponse.length,count);assert.equal(evidence.request.type,'candleSnapshot');assert.equal(evidence.request.req.endTime,r.asOf);assert.ok(evidence.request.req.startTime<=Math.floor(r.asOf/C.intervals[interval])*C.intervals[interval]-150*C.intervals[interval]);assert.ok(Number.isSafeInteger(evidence.receivedAt));assert.ok(Number.isSafeInteger(evidence.sequence));assert.equal(evidence.rows.at(-1).T,Math.floor(r.asOf/C.intervals[interval])*C.intervals[interval]-1);assert.ok(r.rows.some(x=>x.coin==='ALT'&&x.stage==='indicator_warmup'));
    assert.equal(h.requests.some(x=>x.body.type==='l2Book'&&x.body.coin==='ALT'),false);
  }
});
test('empty, gapped, stale, malformed and failed short responses remain unknown data errors rather than warmup',async()=>{
  const changes=[rows=>[],rows=>rows.slice(-100).filter((_,i)=>i!==25),rows=>rows.slice(-100,-1),rows=>{const out=rows.slice(-100);out[25]={...out[25],h:'not-a-price'};return out;},()=>{throw Error('public_http_503');}];
  for(const change of changes){
    const h=harness((b,n)=>b.type==='candleSnapshot'&&b.req.coin==='ALT'&&b.req.interval==='1d'?change(fixture(b,n)):fixture(b,n)),r=await h.run();
    assert.equal(r.warmupExclusions.length,0);assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>x.coin==='ALT'&&x.stage==='base'));assert.ok(r.rows.some(x=>x.coin==='ALT'&&x.stage==='data_error'));assert.equal(r.baselineSelected.plan.coin,'BETA');
  }
});
test('a short delta response cannot be mistaken for full-lookback indicator warmup',async()=>{
  const at=Date.UTC(2026,11,9,6,10),ms=C.intervals['1d'],oldEnd=at-48*ms,oldRows=bars({type:'candleSnapshot',req:{coin:'ALT',interval:'1d',endTime:oldEnd}}),state={cache:{'ALT|1d':{schema:1,coin:'ALT',interval:'1d',rows:oldRows,savedAt:at,fullFetchedAt:at}}};
  const h=harness((b,n)=>b.type==='candleSnapshot'&&b.req.coin==='ALT'&&b.req.interval==='1d'?fixture(b,n).slice(-2):fixture(b,n),{initial:at,state}),r=await h.run();
  assert.equal(r.warmupExclusions.length,0);assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>x.coin==='ALT'));const req=h.requests.find(x=>x.body.type==='candleSnapshot'&&x.body.req.coin==='ALT'&&x.body.req.interval==='1d').body.req;assert.ok(req.startTime>Math.floor(r.asOf/ms)*ms-150*ms);
});
test('successful but stale, future-clock or wrong-coin book responses are unavailable, never a profitable wait',async()=>{
  for(const mutate of [book=>book.time-=5000,book=>book.time+=5000,book=>book.coin='OTHER',book=>book.time+=.5]){
    const h=harness((body,at)=>{const raw=fixture(body,at);if(body.type==='l2Book')mutate(raw);return raw;}),r=await h.run();
    assert.equal(r.baselineStatus,'unavailable');assert.equal(r.candidateStatus,'unavailable');assert.equal(r.baselineSelected,null);assert.equal(r.candidateSelected,null);assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>x.stage==='quote'&&/final_quote_/.test(x.error)));
  }
});
test('a one-off final ranking delay refreshes all final sources before a valid decision',async()=>{
  const original=S.rankCandidates;let calls=0,h;
  S.rankCandidates=(...args)=>{const out=original(...args);if(++calls===1)h.advance(5000);return out;};
  try{
    h=harness();const r=await h.run();assert.equal(r.baselineStatus,'selected');assert.equal(r.candidateStatus,'selected');assert.equal(r.primaryEligible,true);assert.ok(r.screeningPasses[0].sourceRefreshes.some(x=>x.stage==='after_ranking'));assert.equal(r.errors.length,0);assert.ok(r.decisionAt-r.baselineSelected.plan.book.receivedAt<=2500);assert.ok(r.decisionAt-r.candidateSelected.plan.book.receivedAt<=2500);
  }finally{S.rankCandidates=original;}
});
test('persistent final ranking delays cannot turn stale source exclusions into clean WAIT or a replacement comparison',async()=>{
  const original=S.rankCandidates;let h;
  S.rankCandidates=(...args)=>{const out=original(...args);h.advance(5000);return out;};
  try{
    h=harness();const r=await h.run();assert.equal(r.status,'refresh_required');assert.equal(r.baselineStatus,'unavailable');assert.equal(r.candidateStatus,'unavailable');assert.equal(r.primaryEligible,false);assert.equal(r.baselineSelected,null);assert.equal(r.candidateSelected,null);assert.ok(r.errors.some(x=>x.stage==='final_source'&&x.error==='final_quote_stale_or_clock_mismatch'));
  }finally{S.rankCandidates=original;}
});
test('funding that ages out during quote retrieval remains unavailable rather than an ordinary no-entry decision',async()=>{
  let advanced=false,h;h=harness((body,at,env)=>{if(body.type==='l2Book'&&!advanced){advanced=true;env.advance(20000);}return fixture(body,h.now());});const r=await h.run();
  assert.equal(r.baselineStatus,'unavailable');assert.equal(r.candidateStatus,'unavailable');assert.equal(r.primaryEligible,false);assert.ok(r.errors.some(x=>x.error.includes('final_funding_stale_or_clock_mismatch')));
});
