'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
function adapter(file,cut,exports){
 const source=fs.readFileSync(path.join(__dirname,file),'utf8'),at=source.indexOf(cut);assert.ok(at>0);
 const filename=path.join(__dirname,'__virtual_'+file),m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(__dirname);m._compile(source.slice(0,at)+'\nmodule.exports={'+exports+'};',filename);return m.exports;
}
const {harness,fixture}=adapter('test_app.cjs','for(const [demo,side]','harness,fixture');
const {uiHarness}=adapter('test_forward_ui.cjs',"test('v6 locks",'uiHarness');
const NOW=Date.UTC(2026,11,6,12,10),DAY=86400000,closedAt=Math.floor(NOW/DAY)*DAY-1;
function savedContext(daily){return [{id:'old-context',marketContext:{btcDaily:{close:110,ema20:99,ema50:100,regime:'mixed',closedAt,...daily}}}];}

test('background links explicitly identify preserved v4 collection instead of claiming a v6 scheduler',()=>{
 const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
 assert.match(html,/기존 v4의 정기 관찰 기록/);assert.match(html,/기존 v4 규칙/);assert.match(html,/v6의 단기 선별 결과는 이 기기의 탐색 기록/);
 for(const url of ['https://github.com/VanJoeChun/hl-scanner/tree/hl-v4-candle-data-001','https://github.com/VanJoeChun/hl-scanner/actions/workflows/hl-v4-observe.yml'])assert.ok(html.includes(`href="${url}"`));
 assert.doesNotMatch(html,/hl-v6-observe|hl-v6-candle-data/);
});

test('BTC banner uses close versus EMA50, independent of legacy EMA20 regime',()=>{
 const h=harness({saved:savedContext({})});assert.match(h.elements.btcTrend.textContent,/상승 추세/);assert.match(h.elements.btcTrendDetail.textContent,/EMA50 100/);assert.equal(h.requests.length,0);
});
test('BTC banner marks equal, stale daily and unavailable contexts honestly',()=>{
 const equal=harness({saved:savedContext({close:100})});assert.match(equal.elements.btcTrend.textContent,/중립/);
 const stale=harness({saved:savedContext({closedAt:closedAt-DAY})});assert.match(stale.elements.btcTrend.textContent,/이전 일봉/);assert.match(stale.elements.btcTrendDetail.textContent,/재조회 필요/);
 const invalid=harness({saved:savedContext({close:null})});assert.match(invalid.elements.btcTrend.textContent,/확인 전/);
 const future=harness({saved:savedContext({closedAt:NOW+DAY})});assert.match(future.elements.btcTrend.textContent,/확인 전/);
});
test('BTC banner expires at UTC daily boundary without additional requests',()=>{
 const h=harness({saved:savedContext({})});h.advance(DAY);h.intervals[0]();assert.match(h.elements.btcTrend.textContent,/이전 일봉/);assert.equal(h.requests.length,0);
});
test('countertrend LONG remains selected and receives warning instead of directional filter',async()=>{
 const fetcher=(req,now)=>{
  const raw=fixture(req,now);if(req.type!=='candleSnapshot'||req.req.coin!=='BTC'||req.req.interval!=='1d')return raw;
  return raw.map((c,i)=>({...c,o:String(100+(219-i)*.02),h:String(101+(219-i)*.02),l:String(99+(219-i)*.02),c:String(100+(219-i)*.02)}));
 };
 const h=harness({fetcher});await h.click('scan');const r=h.history()[0];assert.equal(r.selected.plan.side,'L');assert.equal(r.marketContext.btcDaily.closeVsEma50,'down');assert.match(h.elements.result.innerHTML,/BTC 하락 추세 중 롱/);assert.match(h.elements.btcTrend.textContent,/하락 추세/);
});
test('same-direction LONG stays selected without an opposite-trend warning',async()=>{
 const h=harness({fetcher:fixture});await h.click('scan');const r=h.history()[0];assert.equal(r.selected.plan.side,'L');assert.equal(r.marketContext.btcDaily.closeVsEma50,'up');assert.doesNotMatch(h.elements.result.innerHTML,/반대 방향의 추천/);
});
test('countertrend SHORT remains selected and receives BTC-up warning',async()=>{
 const fetcher=(req,now)=>{
  const raw=fixture(req,now);if(req.type!=='candleSnapshot'||req.req.coin==='BTC'&&req.req.interval!=='1m')return raw;
  const range=req.req.interval==='15m'?.001:.7;
  return raw.map((c,i)=>{const v=100+(219-i)*.01;return {...c,o:String(v),h:String(v+range),l:String(v-range),c:String(v)};});
 };
 const h=harness({fetcher});await h.click('scan');const r=h.history()[0];assert.ok(r.selected,JSON.stringify(r));assert.equal(r.selected.plan.side,'S');assert.equal(r.marketContext.btcDaily.closeVsEma50,'up');assert.match(h.elements.result.innerHTML,/BTC 상승 추세 중 숏/);
});
test('same recommendation comparison displays independent parameters and provisional costs safely',()=>{
 const h=uiHarness({snapshot:{comparison:{mode:'paired_shadow',pairs:[{id:'pair1',coin:'<ALT>',side:'S',createdAt:NOW,baseline:{status:'closed',entry:100,stop:101,tp1:99,tp2:97,qty:1,net:-1.1,netR:-1.1,fees:.1,funding:null,netStatus:'provisional',reason:'<unsafe>'},candidate:{status:'open',entry:100,stop:102,tp1:98,tp2:94,qty:.5,net:null,fees:.05,funding:0,netStatus:'provisional'}}]}}});
 const out=h.elements.comparisonPairs.innerHTML;assert.match(out,/0.75 ATR · 8h/);assert.match(out,/1.5 ATR · 24h/);assert.match(out,/-1.100 USDC/);assert.match(out,/잠정\/부분값/);assert.match(out,/&lt;ALT&gt;/);assert.doesNotMatch(out,/<unsafe>/);assert.match(out,/미확정/);assert.match(h.elements.comparisonStatus.textContent,/같은 추천 1건/);assert.deepEqual(h.calls,[]);
});
