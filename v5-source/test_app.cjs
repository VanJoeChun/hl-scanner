'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const C=require('./core.js'),S=require('./selection.js');
const CandleCache=fs.existsSync(__dirname+'/candle_cache.js')?require('./candle_cache.js'):undefined;
const html=fs.readFileSync(__dirname+'/index.html','utf8'),source=fs.readFileSync(__dirname+'/app.js','utf8'),STORE='hl_mobile_v5_history';

// Exercise the shipped single-button UI and its public-data adapter without network access.
function harness({demo='',fetcher,saved,locks,cacheStore}={}){
  let now=Date.UTC(2026,11,6,12,10),timerId=0,writes=0;
  const elements={},requests=[],values=new Map(),downloads=[],blobs=new Map(),timers=new Map(),intervals=[],docEvents={};
  class Element{
    constructor(id,value=''){this.id=id;this.value=String(value);this.textContent='';this._html='';this.listeners={};this.style={};this.className='';this.classList={remove:()=>{}};}
    addEventListener(n,cb){(this.listeners[n] ||= []).push(cb);}
    async dispatch(){for(const cb of this.listeners.click||[])await cb();}
    set innerHTML(v){this._html=v;for(const match of v.matchAll(/\bid="([^"]+)"/g))elements[match[1]] ||= new Element(match[1]);}
    get innerHTML(){return this._html;}
    click(){downloads.push({name:this.download,blob:blobs.get(this.href)});}
  }
  for(const m of html.matchAll(/<[a-z][a-z0-9]*\b([^>]*\bid="([^"]+)"[^>]*)>/g))elements[m[2]]=new Element(m[2],m[1].match(/\bvalue="([^"]*)"/)?.[1]||'');
  // Match the browser's selected option, so the regression exercises the shipped default.
  const scopeOptions=[...html.match(/<select\b[^>]*\bid="universeLimit"[^>]*>([\s\S]*?)<\/select>/)[1].matchAll(/<option\b([^>]*)>/g)];
  const selectedScope=scopeOptions.find(m=>/\bselected\b/.test(m[1]))||scopeOptions[0];
  elements.universeLimit.value=selectedScope[1].match(/\bvalue="([^"]*)"/)[1];
  class ClockDate extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  class TestURL extends URL{}
  TestURL.createObjectURL=blob=>{const id='blob:test-'+blobs.size;blobs.set(id,blob);return id;};TestURL.revokeObjectURL=()=>{};
  if(saved!==undefined)values.set(STORE,typeof saved==='string'?saved:JSON.stringify(saved));
  const context={HLCore:C,HLDirection:require('./direction.js'),HLSelection:S,HLCandleCache:cacheStore?{...CandleCache,createIndexedDBStore:()=>cacheStore}:CandleCache,
    indexedDB:cacheStore?{}:undefined,Date:ClockDate,URL:TestURL,URLSearchParams,Blob,AbortController,console,navigator:{locks},
    location:{search:demo?'?demo='+demo:''},localStorage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>{writes++;values.set(k,String(v));}},
    document:{hidden:false,getElementById:id=>elements[id]||null,createElement:()=>new Element('download'),addEventListener:(n,cb)=>(docEvents[n] ||= []).push(cb)},
    setInterval:fn=>{intervals.push(fn);return intervals.length;},
    setTimeout:(fn,ms)=>{const id=++timerId;if(ms===1800||ms===9000)timers.set(id,{fn,ms,due:now+ms});else queueMicrotask(()=>{now+=ms;fn();});return id;},clearTimeout:id=>timers.delete(id),
    fetch:async(url,options)=>{
      now+=2;const body=JSON.parse(options.body);requests.push({url,options,body});if(!fetcher)throw Error('Unexpected network access');
      let abort;
      const value=await new Promise((resolve,reject)=>{
        abort=()=>reject(Object.assign(Error('Aborted'),{name:'AbortError'}));
        if(options.signal.aborted){abort();return;}
        options.signal.addEventListener('abort',abort,{once:true});
        Promise.resolve().then(()=>fetcher(body,now,options)).then(resolve,reject);
      }).finally(()=>options.signal.removeEventListener('abort',abort));
      return {ok:true,json:async()=>value};
    }};
  context.window=context;vm.runInNewContext(source,context,{filename:'mobile-app.js'});
  return {elements,requests,values,intervals,docEvents,writes:()=>writes,advance:ms=>now+=ms,
    pendingTimeouts:ms=>[...timers.values()].filter(t=>t.ms===ms),
    fireTimeout(ms){const [id,t]=[...timers].filter(([,t])=>t.ms===ms).sort((a,b)=>a[1].due-b[1].due)[0]||[];assert.ok(t,'Expected pending timeout '+ms);timers.delete(id);now=Math.max(now,t.due);t.fn();},
    click:id=>elements[id].dispatch(),history:()=>JSON.parse(values.get(STORE)||'[]'),
    async exported(){await elements.export.dispatch();return JSON.parse(await downloads.at(-1).blob.text());}};
}
function fixture(req,now){
  if(req.type==='metaAndAssetCtxs')return [{universe:[{name:'ALT',szDecimals:2,maxLeverage:10},{name:'BETA',szDecimals:2,maxLeverage:10}]},[{dayNtlVlm:'10000000',funding:'0.00001'},{dayNtlVlm:'20000000',funding:'0.00001'}]];
  if(req.type==='candleSnapshot'){
    const {coin,interval,endTime}=req.req,ms=C.intervals[interval],end=Math.floor(endTime/ms)*ms;
    const slope=interval==='1d'?(coin==='BTC'?.01:.04):.01;
    return Array.from({length:220},(_,i)=>{const c=100-(219-i)*slope;return {t:end-(220-i)*ms,T:end-(219-i)*ms-1,o:String(c-.005),h:String(c+.7),l:String(c-.7),c:String(c),v:'100'};});
  }
  if(req.type==='l2Book'){const mid=req.coin==='ALT'?99.90:99.94;return {coin:req.coin,time:now,levels:[[{px:String(mid-.01),sz:'100'}],[{px:String(mid+.01),sz:'100'}]]};}
  throw Error('Unexpected API type '+req.type);
}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function until(predicate){for(let i=0;i<1000;i++){if(predicate())return;await Promise.resolve();}assert.fail('Async request not reached');}

for(const [demo,side] of [['long','롱'],['short','숏']])test(`${demo} demo displays exactly one coin and entry/stop/targets without requests or storage`,async()=>{
  const h=harness({demo}),out=h.elements.result.innerHTML;
  assert.equal((out.match(/<article /g)||[]).length,1);assert.match(out,new RegExp(side));assert.match(out,/진입 기준/);assert.match(out,/손절/);assert.match(out,/1차 익절/);assert.match(out,/2차 익절/);
  assert.equal(h.requests.length,0);assert.equal(h.writes(),0);const data=await h.exported();assert.equal(data.history[0].selected.plan.settings.capital,200);
  h.advance(31000);h.intervals[0]();assert.match(h.elements.freshness.textContent,/다시 탐색/);
});
test('no-match demo shows waiting without inventing a recommendation and records the outcome',async()=>{
  const h=harness({demo:'none'});assert.match(h.elements.result.innerHTML,/진입 대기/);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
  const data=await h.exported();assert.equal(data.history.length,1);assert.equal(data.history[0].selected,null);assert.equal(data.history[0].status,'no_match');assert.equal(h.requests.length,0);
});
test('real adapter fixture compares two coins, displays one, and uses public credential-free requests only',async()=>{
  const h=harness({fetcher:fixture});await h.click('scan');
  const record=h.history()[0];assert.equal(record.status,'selected',JSON.stringify(record));assert.equal(record.scopeCount,2);assert.equal(record.validCount,2);assert.equal(record.selected.plan.coin,'ALT');assert.ok(record.direction,'v5 방향 판단 기록');assert.equal(record.direction.model,'hl-v5-direction-C1-obs-001');assert.ok([1,0,-1].includes(record.direction.verdict));assert.ok(record.direction.error||record.direction.inputs.d1ClosedAt<record.asOf);assert.ok(record.screeningPasses.at(-1).breadth.total>=1);assert.match(h.elements.result.innerHTML,/방향 판단\(관찰용\)/);
  const out=h.elements.result.innerHTML;assert.equal((out.match(/<article /g)||[]).length,1);assert.match(out,/>ALT<\/h2>/);assert.doesNotMatch(out,/>BETA<\/h2>/);
  assert.ok(h.requests.every(r=>r.url==='https://api.hyperliquid.xyz/info'&&r.options.credentials==='omit'&&['metaAndAssetCtxs','candleSnapshot','l2Book'].includes(r.body.type)));
  const cuts=h.requests.filter(r=>r.body.type==='candleSnapshot').map(r=>r.body.req.endTime);assert.equal(new Set(cuts).size,1);
});
test('repeat scan reuses completed candles but refreshes quotes and preserves each selection record',async()=>{
  const h=harness({fetcher:fixture});await h.click('scan');const candleCount=h.requests.filter(r=>r.body.type==='candleSnapshot').length,bookCount=h.requests.filter(r=>r.body.type==='l2Book').length,metaCount=h.requests.filter(r=>r.body.type==='metaAndAssetCtxs').length;
  const first=h.history()[0];h.advance(1000);await h.click('scan');
  assert.equal(h.requests.filter(r=>r.body.type==='candleSnapshot').length,candleCount);assert.ok(h.requests.filter(r=>r.body.type==='l2Book').length>bookCount);
  assert.equal(h.requests.filter(r=>r.body.type==='metaAndAssetCtxs').length,metaCount+2,'cached candles must not replace current market/funding reads');
  assert.equal(h.history().length,2);const second=h.history()[1];assert.equal(second.status,'selected');
  assert.equal(second.selected.plan.coin,first.selected.plan.coin);assert.equal(second.selected.plan.entry,first.selected.plan.entry);
  assert.ok(second.selected.plan.book.time>first.selected.plan.book.time);assert.ok(second.selected.plan.signal.fundingObservedAt>first.selected.plan.signal.fundingObservedAt);
});
test('a failing15-minute direction avoids4-hour download without forcing a candidate',async()=>{
  const h=harness({fetcher:(req,now)=>{
    const value=fixture(req,now);
    if(req.type==='candleSnapshot'&&req.req.interval==='15m')return value.map((row,i)=>{
      const c=100+(219-i)*.01;return {...row,o:String(c-.005),h:String(c+.7),l:String(c-.7),c:String(c)};
    });
    return value;
  }});
  await h.click('scan');const record=h.history()[0];
  assert.equal(record.scopeCount,2);assert.equal(record.rows.length,2);assert.equal(record.status,'no_match');
  assert.ok(record.rows.every(r=>r.stage==='quarter_mixed'));
  assert.equal(h.requests.filter(r=>r.body.type==='candleSnapshot'&&r.body.req.interval==='4h').length,0);
  assert.equal(h.requests.filter(r=>r.body.type==='candleSnapshot'&&r.body.req.interval==='15m').length,2);
  assert.equal(h.requests.filter(r=>r.body.type==='l2Book').length,0);assert.match(h.elements.result.innerHTML,/진입 대기/);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);
});
test('reloaded page reuses persistent completed bars while refreshing funding and executable quotes',async()=>{
  const rows=new Map();let reads=0,writes=0;
  const cacheStore={get:async key=>{reads++;return rows.has(key)?structuredClone(rows.get(key)):undefined;},set:async(key,value)=>{writes++;rows.set(key,structuredClone(value));}};
  const first=harness({fetcher:fixture,cacheStore});await first.click('scan');assert.ok(writes>0,'completed candles must be persisted');
  const prior=first.history(),firstPick=prior[0].selected;assert.ok(firstPick);const readsBeforeReload=reads;
  const reloaded=harness({fetcher:fixture,cacheStore,saved:prior});reloaded.advance(1000);await reloaded.click('scan');
  const records=reloaded.history();assert.equal(records.length,2);assert.deepEqual(records[0],prior[0]);
  const record=records.at(-1);assert.equal(record.status,'selected');assert.equal(record.selected.plan.coin,firstPick.plan.coin);
  assert.ok(reads>readsBeforeReload,'a new application instance must read persisted bars');
  assert.equal(reloaded.requests.filter(r=>r.body.type==='candleSnapshot').length,0);
  assert.equal(reloaded.requests.filter(r=>r.body.type==='metaAndAssetCtxs').length,2);
  assert.equal(reloaded.requests.filter(r=>r.body.type==='l2Book').length,2);
  assert.ok(record.selected.plan.book.time>firstPick.plan.book.time);assert.ok(record.selected.plan.signal.fundingObservedAt>firstPick.plan.signal.fundingObservedAt);
});
test('failed scan clears previous pick and records failure instead of falling back to old prices',async()=>{
  let fail=false;const h=harness({fetcher:(req,now)=>{if(fail)throw Error('offline');return fixture(req,now);}});await h.click('scan');assert.match(h.elements.result.innerHTML,/<article /);fail=true;await h.click('scan');
  assert.match(h.elements.result.innerHTML,/시세 확인 실패/);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);assert.equal(h.history().at(-1).selected,null);assert.equal(h.history().at(-1).status,'failed');
});
test('second tap cancels deferred request and its late response cannot create a recommendation',async()=>{
  const gate=deferred(),h=harness({fetcher:()=>gate.promise});const pending=h.click('scan');await until(()=>h.requests.length===1);await h.click('scan');gate.resolve(fixture({type:'metaAndAssetCtxs'},0));await pending;
  assert.equal(h.requests.length,1);assert.match(h.elements.result.innerHTML,/탐색 중지/);assert.doesNotMatch(h.elements.result.innerHTML,/<article /);assert.equal(h.history()[0].status,'cancelled');
});
test('ineligible universe returns no selection and keeps the no-match record available for export',async()=>{
  const h=harness({fetcher:()=>[{universe:[]},[]]});await h.click('scan');assert.match(h.elements.result.innerHTML,/진입 대기/);assert.equal(h.requests.length,1);assert.equal(h.history()[0].status,'no_eligible');assert.equal((await h.exported()).history[0].selected,null);
});
function fullUniverseFixture(req,now){
  if(req.type==='metaAndAssetCtxs'){
    const universe=Array.from({length:25},(_,i)=>({name:'COIN_'+String(i+1).padStart(2,'0'),szDecimals:2,maxLeverage:10}));
    const contexts=universe.map((_,i)=>({dayNtlVlm:String(50000000-i*100000),funding:'0.00001'}));
    universe.push({name:'BELOW_VOLUME',szDecimals:2,maxLeverage:10},{name:'DELISTED',szDecimals:2,maxLeverage:10,isDelisted:true});
    contexts.push({dayNtlVlm:'900000',funding:'0.00001'},{dayNtlVlm:'90000000',funding:'0.00001'});
    return [{universe},contexts];
  }
  // A flat daily trend fails at the first completed-candle stage: no deep frames or quotes needed.
  if(req.type==='candleSnapshot')return fixture(req,now).map(row=>({...row,o:'100',h:'101',l:'99',c:'100'}));
  throw Error('Unexpected full-universe request '+req.type);
}
test('default whole-universe scan examines eligible coins beyond20 and records volume/delisting exclusions',async()=>{
  const h=harness({fetcher:fullUniverseFixture});assert.equal(h.elements.universeLimit.value,'0');
  await h.click('scan');const record=h.history()[0];
  assert.equal(record.settings.universeLimit,0);assert.equal(record.listedCount,26);assert.equal(record.volumeExcludedCount,1);
  assert.equal(record.eligibleCount,25);assert.equal(record.scopeCount,25);assert.equal(record.rows.length,25);assert.equal(record.status,'no_match');
  assert.ok(record.rows.some(row=>row.coin==='COIN_25'),'lowest-volume eligible coin must not be truncated');
  const inspected=h.requests.filter(r=>r.body.type==='candleSnapshot').map(r=>r.body.req.coin);
  assert.ok(inspected.includes('COIN_25'));assert.ok(!inspected.includes('BELOW_VOLUME'));assert.ok(!inspected.includes('DELISTED'));
  assert.equal(h.requests.filter(r=>r.body.type==='l2Book').length,0);
});
test('a user can still explicitly select a20-coin scan without changing the whole-universe default',async()=>{
  const h=harness({fetcher:fullUniverseFixture});assert.equal(h.elements.universeLimit.value,'0');h.elements.universeLimit.value='20';
  await h.click('scan');const record=h.history()[0];assert.equal(record.settings.universeLimit,20);assert.equal(record.eligibleCount,25);assert.equal(record.scopeCount,20);
  assert.equal(record.rows.length,20);assert.ok(!record.rows.some(row=>row.coin==='COIN_25'));
});
test('an initial funding failure is rechecked and can pass at final current funding snapshot',async()=>{
  let metaCount=0;
  const h=harness({fetcher:(req,now)=>{
    const value=fixture(req,now);
    if(req.type==='metaAndAssetCtxs'&&++metaCount===1)for(const c of value[1])c.funding='0.001';
    return value;
  }});
  await h.click('scan');const record=h.history()[0];
  assert.equal(metaCount,2);assert.equal(record.status,'selected');assert.equal(record.selected.plan.coin,'ALT');
  assert.ok(record.rows.every(r=>r.signal.score===5));assert.equal(record.selected.plan.signal.score,6);assert.equal(record.selected.plan.signal.funding,.00001);
});
test('one hanging quote times out once at1.8s while the other fresh candidate remains selectable',async()=>{
  let heldAt;
  const h=harness({fetcher:(req,now)=>{
    if(req.type==='l2Book'&&req.coin==='BETA'){heldAt=now;return new Promise(()=>{});}
    return fixture(req,now);
  }});
  const pending=h.click('scan');
  await until(()=>h.requests.filter(r=>r.body.type==='l2Book').length===2&&h.pendingTimeouts(1800).length===1);
  h.fireTimeout(1800);await pending;const record=h.history()[0];
  assert.equal(record.status,'partial_selected');assert.equal(record.selected.plan.coin,'ALT');assert.equal(record.validCount,1);
  assert.ok(record.finishedAt-heldAt<=1800);assert.ok(record.finishedAt-record.selected.plan.book.receivedAt<2500);
  assert.equal(h.requests.filter(r=>r.body.type==='l2Book'&&r.body.coin==='BETA').length,1);
  assert.ok(record.errors.some(e=>e.coin==='BETA'&&/Aborted/.test(e.error)));assert.match(h.elements.result.innerHTML,/자료 오류 1개/);
});
test('rejected browser history lock leaves the button usable and in-memory record exportable',async()=>{
  let lockAttempts=0;
  const h=harness({fetcher:fixture,locks:{request:async()=>{lockAttempts++;throw Object.assign(Error('Blocked lock'),{name:'SecurityError'});}}});
  await h.click('scan');assert.equal(lockAttempts,1);assert.equal(h.elements.scan.textContent,'다시 탐색');assert.match(h.elements.error.textContent,/기록 잠금/);
  assert.equal(h.writes(),0);const data=await h.exported();assert.equal(data.history.length,1);assert.equal(data.history[0].status,'selected');assert.equal(data.history[0].selected.plan.coin,'ALT');
  // A subsequent tap starts a new scan, rather than remaining stuck in cancellation mode.
  await h.click('scan');assert.equal((await h.exported()).history.length,2);assert.equal(h.elements.scan.textContent,'다시 탐색');
});
