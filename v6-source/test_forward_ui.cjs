'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),Module=require('node:module'),{execFileSync}=require('node:child_process');
const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8'),ui=fs.readFileSync(path.join(__dirname,'forward_ui.js'),'utf8');

function uiHarness({snapshot={},demo='',missingController=false}={}){
  const elements={},events={},docEvents={},intervals=[],calls=[];let subscription;
  for(const match of html.matchAll(/\bid="([^"]+)"/g))elements[match[1]]={textContent:'',innerHTML:'',disabled:false,listeners:{},addEventListener(name,fn){(this.listeners[name]||=[]).push(fn);}};
  const state={ready:true,status:'paused',running:false,storageStatus:'기기 저장 확인',...snapshot};
  const controller={snapshot:()=>state,subscribe(fn){subscription=fn;fn(state);return()=>{};},async start(){calls.push('start');state.running=true;state.status='running';subscription?.(state);},async pause(){calls.push('pause');state.running=false;state.status='paused';subscription?.(state);},async attachScan(record){calls.push(record);},async exportData(){return {schema:'hl-forward-export-v1'};}};
  const document={hidden:false,getElementById:id=>elements[id],addEventListener(name,fn){(docEvents[name]||=[]).push(fn);}};
  const context={document,location:{search:demo?'?demo='+demo:''},URLSearchParams,Date,console,HLForwardController:missingController?undefined:controller,setInterval(fn,ms){intervals.push({fn,ms});},addEventListener(name,fn){(events[name]||=[]).push(fn);}};
  context.window=context;vm.runInNewContext(ui,context,{filename:'forward_ui.js'});
  return {elements,state,document,calls,intervals,update(){subscription?.(state);},async click(id){for(const fn of elements[id].listeners.click||[])await fn();},async scan(record){for(const fn of events['hl:scan-completed']||[])fn({detail:record});await new Promise(resolve=>setImmediate(resolve));},visible(){for(const fn of docEvents.visibilitychange||[])fn();}};
}

test('v6 locks200USDC and0.5% risk and keeps all previous-version navigation',()=>{
  assert.match(html,/<input id="capital"[^>]*value="200"[^>]*readonly/);
  assert.match(html,/<input id="riskPct"[^>]*value="0\.5"[^>]*readonly/);
  for(const target of ['../v3/index.html','../v2/index.html','../index.html'])assert.ok(html.includes(`href="${target}"`));
  assert.match(html,/화면을 닫거나 잠그면 공백/);
});

test('observation requires explicit start; pause and unknown monetary amounts stay clear',async()=>{
  const h=uiHarness();assert.deepEqual(h.calls,[]);assert.equal(h.elements.forwardPause.disabled,true);assert.equal(h.elements.forwardEquity.textContent,'미확정');
  await h.click('forwardStart');assert.deepEqual(h.calls,['start']);assert.equal(h.elements.forwardStart.disabled,true);assert.equal(h.elements.forwardPause.disabled,false);
  await h.click('forwardPause');assert.deepEqual(h.calls,['start','pause']);assert.equal(h.elements.forwardStart.disabled,false);
});

test('full completed scan is passed unchanged while paused without automatic start',async()=>{
  const h=uiHarness(),record={id:'scan1',finishedAt:12,selected:{plan:{coin:'BTC',qty:1}},rows:[{coin:'A'}],errors:[{coin:'B'}]};
  await h.scan(record);assert.equal(h.calls.length,1);assert.equal(h.calls[0],record);assert.equal(h.state.running,false);
});

test('signed funding, uncertain costs and provisional episodes cannot look final',()=>{
  const h=uiHarness({snapshot:{equity:199.7,realizedNet:-.2,unrealizedNet:-.1,fees:.123,funding:-.077,netStatus:'unresolved',fundingUncertain:2,fundingEstimatedCount:4,gapCount:1,verifiedClosedCount:3,provisionalClosedCount:1,episodes:[{symbol:'<BTC>',side:'S',status:'closed',reason:'<unsafe>',net:-.2,fees:.123,funding:null,fundingStatus:'missing',closedAt:Date.UTC(2026,11,7)}]}});
  assert.equal(h.elements.forwardFunding.textContent,'-0.077 USDC');assert.equal(h.elements.forwardFees.textContent,'0.123 USDC');
  assert.equal(h.elements.forwardFundingUncertain.textContent,'2건');assert.equal(h.elements.forwardFundingEstimated.textContent,'4건');assert.equal(h.elements.forwardGaps.textContent,'1건');
  assert.match(h.elements.forwardQuality.textContent,/관측 부분값/);assert.match(h.elements.forwardEpisodes.innerHTML,/잠정\/부분값/);assert.match(h.elements.forwardEpisodes.innerHTML,/펀딩 미확정/);
  assert.match(h.elements.forwardEpisodes.innerHTML,/&lt;BTC&gt;/);assert.doesNotMatch(h.elements.forwardEpisodes.innerHTML,/<unsafe>/);
});

test('snapshot refresh timer skips hidden pages and never initiates controller work',()=>{
  const h=uiHarness({snapshot:{equity:200}}),timer=h.intervals.find(t=>t.ms===5000);assert.ok(timer);
  h.state.equity=198;h.document.hidden=true;timer.fn();assert.equal(h.elements.forwardEquity.textContent,'200.00 USDC');
  h.document.hidden=false;h.visible();assert.equal(h.elements.forwardEquity.textContent,'198.00 USDC');assert.deepEqual(h.calls,[]);
});

test('demo and missing-controller views cannot start or attach real observation',async()=>{
  const demo=uiHarness({demo:'long'});await demo.click('forwardStart');await demo.scan({id:'synthetic'});assert.deepEqual(demo.calls,[]);assert.equal(demo.elements.forwardStart.disabled,true);assert.match(demo.elements.forwardStatus.textContent,/합성 예제/);
  const missing=uiHarness({missingController:true});assert.equal(missing.elements.forwardStart.disabled,true);assert.match(missing.elements.forwardStatus.textContent,/불러오지 못/);
});

// Reuse the scanner's offline adapter, instrumenting only its virtual copy.
const adapterSource=fs.readFileSync(path.join(__dirname,'test_app.cjs'),'utf8');
let adapterPrefix=adapterSource.slice(0,adapterSource.indexOf('for(const [demo,side]'));
adapterPrefix=adapterPrefix.replace("function harness({demo='',fetcher,saved,locks,cacheStore,risk}={}){","function harness({demo='',fetcher,saved,locks,cacheStore,risk,eventLog=[],forwardController}={}){")
  .replace('writes++;values.set(k,String(v));','writes++;eventLog.push({type:"persist",key:k});values.set(k,String(v));')
  .replace('context.window=context;vm.runInNewContext','context.HLForwardController=forwardController;context.CustomEvent=class {constructor(type,init){this.type=type;this.detail=init.detail;}};context.dispatchEvent=event=>eventLog.push({type:event.type,record:event.detail});context.window=context;vm.runInNewContext');
const adapterPath=path.join(__dirname,'__forward_adapter_virtual.cjs'),adapter=new Module(adapterPath,module);adapter.filename=adapterPath;adapter.paths=Module._nodeModulePaths(__dirname);adapter._compile(adapterPrefix+'\nmodule.exports={harness,fixture};\n',adapterPath);
const {harness,fixture}=adapter.exports;

test('scan emits complete v6 record before local-history persistence and isolates v3 storage',async()=>{
  const eventLog=[],h=harness({fetcher:fixture,eventLog});await h.click('scan');
  const eventIndex=eventLog.findIndex(e=>e.type==='hl:scan-completed'),persistIndex=eventLog.findIndex(e=>e.type==='persist'&&e.key==='hl_mobile_v6_history');
  assert.ok(eventIndex>=0);assert.ok(persistIndex>eventIndex);const record=eventLog[eventIndex].record;
  assert.equal(record.version,'hl-mobile-v6.0.0');assert.ok(Number.isFinite(record.finishedAt));assert.ok(record.selected.plan);assert.equal(record.rows.length,2);
  assert.equal(h.values.has('hl_mobile_v3_history'),false);assert.equal(h.history().length,1);
});

test('JSON export includes scanner decisions and asynchronous full forward ledger',async()=>{
  const forward={schema:'hl-forward-export-v1',account:{initial:200,fees:.1},scans:[{id:'ledger1'}]};
  const h=harness({fetcher:fixture,forwardController:{exportData:async()=>forward}});await h.click('scan');
  const exported=await h.exported();assert.equal(exported.history.length,1);assert.deepEqual(exported.forward,forward);
});

test('single-file builder includes selection, paper ledger and observer in dependency order',()=>{
  execFileSync(process.execPath,[path.join(__dirname,'build_standalone.cjs')],{stdio:'pipe'});
  const bundle=fs.readFileSync(path.join(__dirname,'mobile.html'),'utf8'),scripts=[...bundle.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1].trim());
  const files=['core.js','selection.js','timing.js','risk.js','risk_ui.js','candle_cache.js','paper.js','storage.js','comparison.js','observer.js','app.js','forward_ui.js'];
  assert.equal(scripts.length,files.length);assert.doesNotMatch(bundle,/<script\b[^>]*src=/);
  for(let i=0;i<files.length;i++)assert.equal(scripts[i],fs.readFileSync(path.join(__dirname,files[i]),'utf8').replace(/<\/script/gi,'<\\/script').trim(),files[i]);
  assert.ok(bundle.indexOf('<script>')>bundle.indexOf('id="forwardStart"'),'Inline code must execute after the UI exists');
});
