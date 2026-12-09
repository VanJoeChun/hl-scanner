const test=require('node:test'),assert=require('node:assert');const F=require('./flow_core.cjs');
const MIN=6e4,t0=Date.UTC(2026,11,10,0,0);
function feed(c,{from,to,trend=1,oiTrend=1,buyBias=0.6,stepMs=5000}){for(let at=from;at<to;at+=stepMs){const k=(at-from)/MIN;
  F.addCtx(c,{openInterest:String(1000*(1+0.001*oiTrend*k)),markPx:String(100*(1+0.0005*trend*k))},at);
  F.addTrades(c,[{coin:c.coin,side:'B',px:'100',sz:String(buyBias),time:at,tid:at*2},{coin:c.coin,side:'A',px:'100',sz:String(1-buyBias),time:at,tid:at*2+1}],at+50)}}
test('정상: 가격·OI·매수 흐름 모두 추천 방향이면 진입, 반대 방향 추천이면 건너뜀',()=>{const c=F.createCoin('X');F.openSession(c,t0);feed(c,{from:t0,to:t0+70*MIN});const t=t0+70*MIN;
  assert.equal(F.h4(c,t,1).status,'enter');assert.equal(F.h4(c,t,-1).status,'skip')});
test('가격 상승 + OI 감소(포지션 축소 동반) → 건너뜀',()=>{const c=F.createCoin('X');F.openSession(c,t0);feed(c,{from:t0,to:t0+70*MIN,oiTrend:-1});assert.equal(F.h4(c,t0+70*MIN,1).status,'skip')});
test('구독 시작이 창 시작보다 늦으면 판단불가(신호 후 구독한 흐름을 과거 전체로 취급 금지)',()=>{const c=F.createCoin('X');F.openSession(c,t0+30*MIN);feed(c,{from:t0+30*MIN,to:t0+70*MIN});assert.equal(F.h4(c,t0+70*MIN,1).reason,'no_continuous_session')});
test('구독 직후 과거 체결(스냅샷 성격)은 흐름에서 제외',()=>{const c=F.createCoin('X');F.openSession(c,t0);const r=F.addTrades(c,[{side:'B',px:'1',sz:'1',time:t0-4000,tid:1},{side:'A',px:'1',sz:'1',time:t0+10,tid:2}],t0+100);assert.equal(r.accepted,1);assert.equal(c.snapshotDropped,1)});
test('중복 체결(coin,time,tid)은 한 번만',()=>{const c=F.createCoin('X');F.openSession(c,t0);const tr={side:'B',px:'1',sz:'1',time:t0+10,tid:5};F.addTrades(c,[tr],t0+20);F.addTrades(c,[tr],t0+30);assert.equal(c.dupes,1)});
test('창 안 재접속·20초 초과 무수신 → 판단불가',()=>{const c=F.createCoin('X');F.openSession(c,t0);feed(c,{from:t0,to:t0+30*MIN});F.closeSession(c,t0+30*MIN,'ws_close');F.openSession(c,t0+31*MIN);feed(c,{from:t0+31*MIN,to:t0+70*MIN});
  assert.equal(F.h4(c,t0+70*MIN,1).status,'unknown');const d=F.createCoin('Y');F.openSession(d,t0);feed(d,{from:t0,to:t0+40*MIN});feed(d,{from:t0+41*MIN,to:t0+70*MIN});assert.equal(F.h4(d,t0+70*MIN,1).reason,'silence_gap_in_window')});
test('창 끝에 ctx 표본 없으면 판단불가',()=>{const c=F.createCoin('X');F.openSession(c,t0);feed(c,{from:t0,to:t0+70*MIN});const t=t0+80*MIN;F.heartbeat(c,t-1000);assert.equal(F.h4(c,t,1).status,'unknown')});
test('미래 자료 차단: t 이후 체결·ctx는 특징에 영향 없음',()=>{const c=F.createCoin('X');F.openSession(c,t0);feed(c,{from:t0,to:t0+70*MIN});const t=t0+70*MIN,a=F.h4(c,t,1);feed(c,{from:t0+70*MIN,to:t0+90*MIN,trend:-5,oiTrend:-5,buyBias:0.01});const b=F.h4(c,t,1);assert.deepEqual(a.features,b.features)});
test('정리(prune) 후 오래된 키 삭제·최근 창 유지',()=>{const c=F.createCoin('X');F.openSession(c,t0);feed(c,{from:t0,to:t0+250*MIN,stepMs:10000});F.prune(c,t0+250*MIN);assert.ok(c.buckets.size<=181);assert.equal(F.h4(c,t0+250*MIN,1).status,'enter')});
test('닫힌 세션도 종료 직전 20초 초과 무수신을 정상 커버로 만들지 않음',()=>{const c=F.createCoin('X');F.openSession(c,t0);F.addCtx(c,{openInterest:10,markPx:100},t0+20000);F.closeSession(c,t0+MIN,'close');assert.equal(F.covered(c,t0,t0+MIN).ok,false)});
test('추천 이후 수신한 과거 체결은 보존하지만 그 추천 특징에 반영하지 않음',()=>{const c=F.createCoin('X');F.openSession(c,t0);const t=t0+70*MIN;feed(c,{from:t0,to:t});const before=F.h4(c,t,1);const accepted=F.addTrades(c,[{coin:'X',side:'A',px:100,sz:1e9,time:t-1000,tid:'late'}],t+1000);assert.equal(accepted.accepted,1);assert.deepEqual(F.h4(c,t,1).features,before.features);const row=F.minuteEvidence(c,t-MIN,t+2000);assert.ok(row.segments.flatMap(x=>x.flowEvents).some(e=>e[0]===t-1000&&e[1]===t+1000))});
