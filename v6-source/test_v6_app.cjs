'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');

// Exercise the actual application using the same offline browser adapter as its
// existing regression suite; all market values below are synthetic fixtures.
const adapterSource=fs.readFileSync(path.join(__dirname,'test_app.cjs'),'utf8'),marker=adapterSource.indexOf('for(const [demo,side]');
assert.ok(marker>0,'Application adapter boundary');
const adapterPath=path.join(__dirname,'__v6_integration_adapter_virtual.cjs'),adapter=new Module(adapterPath,module);
adapter.filename=adapterPath;adapter.paths=Module._nodeModulePaths(__dirname);adapter._compile(adapterSource.slice(0,marker)+'\nmodule.exports={harness,fixture};\n',adapterPath);
const {harness,fixture}=adapter.exports;
const last=h=>h.history().at(-1);
const emptyRisk=()=>({available:true,blockedSides:[],until:{L:null,S:null},events:[],reasons:[]});
function descending(req,rows){
  const slope=req.req.interval==='1d'?(req.req.coin==='BTC'?.01:.04):.01,band=['15m','1m'].includes(req.req.interval)?.001:.7;
  return rows.map((row,i)=>{const c=100+(rows.length-1-i)*slope;return {...row,o:String(c+.0005),h:String(c+band),l:String(c-band),c:String(c)};});
}

test('v6 cold scan crosses minute boundaries without rescreening base indicators, then uses fresh minute evidence',async()=>{
  let h,advanced=false;
  h=harness({fetcher:(req,now)=>{
    if(!advanced&&req.type==='candleSnapshot'&&req.req.interval==='1d'){advanced=true;h.advance(65000);}
    return fixture(req,now);
  }});
  await h.click('scan');const r=last(h);
  assert.ok(r.selected,JSON.stringify({status:r.status,errors:r.errors,excluded:r.excluded}));
  assert.equal(r.screeningPasses.length,1,'A new minute must refresh timing, not restart the whole base scan');
  const base=h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1d').map(x=>x.body.req.endTime),minute=h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1m').map(x=>x.body.req.endTime);
  assert.ok(minute.length>=3,'BTC and both candidate minute data must be observed');
  assert.ok(Math.min(...minute)>Math.min(...base)+60000,'Timing uses a new final-stage cutoff');
  assert.equal(new Set(minute.map(t=>Math.floor(t/60000))).size,1,'Final timing shares one completed-minute window');
});

test('v6 refreshes the final minute and quote stage when a minute closes during quote retrieval',async()=>{
  let h,advanced=false;
  h=harness({fetcher:(req,now)=>{
    if(!advanced&&req.type==='l2Book'){advanced=true;h.advance(61000);}
    return fixture(req,now);
  }});
  await h.click('scan');const r=last(h);
  assert.ok(r.selected,JSON.stringify({status:r.status,errors:r.errors,excluded:r.excluded}));assert.equal(r.screeningPasses.length,1);
  const minuteWindows=h.requests.filter(x=>x.body.type==='candleSnapshot'&&x.body.req.interval==='1m').map(x=>Math.floor(x.body.req.endTime/60000));
  assert.ok(new Set(minuteWindows).size>=2,'A new final timing window must be downloaded');
  assert.ok(h.requests.filter(x=>x.body.type==='l2Book').length>=4,'Old quotes must be replaced');
  assert.ok(r.finishedAt-r.selected.plan.book.receivedAt<2500,'The displayed quote is fresh after the refresh');
});

test('v6 excludes the original nearest candidate when its own short momentum opposes the long recommendation',async()=>{
  const h=harness({fetcher:(req,now)=>{const raw=fixture(req,now);return req.type==='candleSnapshot'&&req.req.interval==='1m'&&req.req.coin==='ALT'?descending(req,raw):raw;}});
  await h.click('scan');const r=last(h);
  assert.ok(r.selected,JSON.stringify({status:r.status,errors:r.errors,excluded:r.excluded}));
  assert.equal(r.selected.plan.coin,'BETA');assert.equal(r.selected.plan.side,'L');
  assert.doesNotMatch(h.elements.result.innerHTML,/>ALT<\/h2>/);
});

test('v6 bullish BTC minute momentum vetoes all base short candidates without inventing a long',async()=>{
  const h=harness({fetcher:(req,now)=>{
    const raw=fixture(req,now);
    if(req.type==='candleSnapshot'&&!(req.req.interval==='1m'&&req.req.coin==='BTC'))return descending(req,raw);
    return raw;
  }});
  await h.click('scan');const r=last(h);
  assert.equal(r.selected,null);assert.ok(r.rows.some(x=>x.signal?.side==='S'),'The original base screen really produced shorts');
  assert.ok(r.excluded.some(x=>x.reasons.some(reason=>/BTC.*하락/.test(reason))),'The veto must come from the opposing BTC momentum');
  assert.doesNotMatch(h.elements.result.innerHTML,/<article /);assert.match(h.elements.result.innerHTML,/대기|관망/);
});

test('v6 cannot recommend a coin when the latest completed BTC minute data are unavailable',async()=>{
  const h=harness({fetcher:(req,now)=>req.type==='candleSnapshot'&&req.req.interval==='1m'&&req.req.coin==='BTC'?[]:fixture(req,now)});
  await h.click('scan');assert.equal(last(h).selected,null);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
});

test('v6 reads the stop guard again after a stop is recorded while quotes are in flight',async()=>{
  let stopped=false;const state=emptyRisk(),risk={getState:()=>structuredClone(state)};
  const h=harness({risk,fetcher:(req,now)=>{
    if(!stopped&&req.type==='l2Book'){stopped=true;state.blockedSides=['L'];state.until.L=now+900000;state.events=[{side:'L',at:now}];}
    return fixture(req,now);
  }});
  await h.click('scan');assert.equal(stopped,true);assert.equal(last(h).selected,null,'A stale pre-scan risk snapshot must not authorize a recommendation');
  assert.ok(last(h).excluded.some(x=>x.reasons.some(reason=>/위험|손절|재진입/.test(reason))),'The fresh stop guard is the reason for withholding entry');assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
});

test('v6 cannot authorize entry if local stop-history storage is unavailable',async()=>{
  const state={...emptyRisk(),available:false,reasons:['저장소 확인 불가']},h=harness({risk:{getState:()=>structuredClone(state)},fetcher:fixture});
  await h.click('scan');assert.equal(last(h).selected,null);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
});

test('v6 removes actionable prices when the minute confirmation becomes stale',async()=>{
  const h=harness({fetcher:fixture});await h.click('scan');assert.ok(last(h).selected);
  // The lightweight adapter discovers nested IDs without parsing their contents.
  // Check the original card markup, then the direct child mutation on expiry.
  assert.match(h.elements.result.innerHTML,/id="actionPrices"/);assert.match(h.elements.result.innerHTML,/<dt>진입 기준<\/dt>/);
  const before=h.elements.actionPrices?.innerHTML;
  h.advance(61000);for(const refresh of h.intervals)refresh();
  const after=h.elements.actionPrices.innerHTML;assert.notEqual(after,before);assert.match(after,/재탐색|다시 탐색|만료/);assert.doesNotMatch(after,/<dd>/,'Stale price levels must not look actionable');
});

test('v6 paired paper entries cannot fill after their original minute confirmation has expired',async()=>{
  const X=require('./comparison.js'),h=harness({fetcher:fixture});h.advance(55000);await h.click('scan');const selected=last(h).selected;assert.ok(selected);
  const p=selected.plan,deadline=(Math.floor(p.signal.asOf/60000)+1)*60000;
  assert.ok(p.expiresAt<=deadline,'The frozen plan must carry the same minute expiry as the UI');
  const state=X.create(p.book.receivedAt),pair=X.register(state,selected,'same-minute-entry',p.book.receivedAt);assert.ok(pair.baseline&&pair.candidate,'Both frozen shadow plans must be valid');
  const accounts=X.accounts(state);for(const x of accounts)assert.ok(x.account.signals[0].expiresAt<=deadline,'The candidate arm must inherit the same minute expiry');
  const observe=time=>{const price=p.entry-.05;X.observe(state,{book:{coin:p.coin,time,receivedAt:time,bids:[{px:price-.01,sz:100}],asks:[{px:price+.01,sz:100}]},markPx:price,oraclePx:price,contextReceivedAt:time},time);};
  observe(p.book.receivedAt+1000);for(const x of accounts)assert.equal(x.account.signals[0].status,'pending');
  observe(deadline+1000);for(const x of accounts){assert.equal(x.account.signals[0].status,'unfilled');assert.equal(x.account.fills.length,0,'A later minute cannot execute an old timing recommendation');}
});
