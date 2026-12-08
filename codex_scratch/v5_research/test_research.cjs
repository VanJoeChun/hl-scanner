const test=require('node:test'),assert=require('node:assert');const V=require('./research.cjs');
const H4=144e5,D1=864e5;
function synth(seed,n4=900,trend=0.0005){let x=100,s=seed;const r=()=>{s=(s*16807)%2147483647;return s/2147483647-0.5};const h=[];const t0=Date.UTC(2025,0,1);
  for(let i=0;i<n4;i++){const o=x;x*=1+trend+r()*0.02;h.push({t:t0+i*H4,o,h:Math.max(o,x)*1.003,l:Math.min(o,x)*0.997,c:x})}
  const d=[];for(let i=0;i+6<=h.length;i+=6){const g=h.slice(i,i+6);d.push({t:g[0].t,o:g[0].o,h:Math.max(...g.map(z=>z.h)),l:Math.min(...g.map(z=>z.l)),c:g[5].c})}return {h,d}}
function data(){const out={c4h:{},c1d:{}};const coins={BTC:[1,0.0003],AAA:[7,0.0008],BBB:[11,-0.0006],CCC:[13,0],DDD:[17,0.0004],EEE:[19,-0.0002]};
  for(const [n,[s,tr]] of Object.entries(coins)){const z=synth(s,900,tr);out.c4h[n]=z.h;out.c1d[n]=z.d}return out}
test('미래 봉을 바꿔도 판단 시점 특징값·예측이 바뀌지 않음',()=>{const d=data();const S=V.prepare(d);const t=Date.UTC(2025,4,1,8);
  const f1=V.features(S,'AAA',t,S.BTC);const d2=JSON.parse(JSON.stringify(d));for(const k of ['c4h','c1d'])for(const n in d2[k])for(const b of d2[k][n])if(b.t>=t){b.c*=3;b.h*=3;b.l*=0.1;b.o*=2}
  const S2=V.prepare(d2);const f2=V.features(S2,'AAA',t,S2.BTC);for(const k of ['dClose','d20','d50','hClose','h20','h50','atr4h','rs14','volPct','btcClose','btc50'])assert.strictEqual(f1[k],f2[k],k)});
test('미완성 일봉 제외: 판단 시각에 진행 중인 일봉은 쓰지 않음',()=>{const d=data();const S=V.prepare(d);const t=Date.UTC(2025,4,1,8);const f=V.features(S,'AAA',t,S.BTC);
  const id=V.lastDone(S.AAA.d,D1,t);assert.ok(S.AAA.d[id].t+D1<=t);assert.strictEqual(f.dClose,S.AAA.d[id].c)});
test('손절: 진입 후 저가가 손절 아래면 손절가 체결, 순R≈-1',()=>{const d=data();const S=V.prepare(d);const t=Date.UTC(2025,4,1,8);const f=V.features(S,'AAA',t,S.BTC);
  const s=S.AAA;const i0=f.ih+1;const stop=s.h[i0].o-f.atr4h;s.h[i0].l=stop*0.99;s.h[i0].o=s.h[i0].o;const o=V.outcome(S,'AAA',t,1,8,f);assert.strictEqual(o.how,'stop');assert.ok(Math.abs(o.r+1)<1e-9)});
test('갭 손절은 시가 체결로 1R보다 더 손실',()=>{const d=data();const S=V.prepare(d);const t=Date.UTC(2025,4,1,8);const f=V.features(S,'AAA',t,S.BTC);
  const s=S.AAA;const i0=f.ih+1;const stop=s.h[i0].o-f.atr4h;s.h[i0+1].o=stop*0.95;s.h[i0+1].l=stop*0.9;s.h[i0].l=stop*1.01;const o=V.outcome(S,'AAA',t,1,8,f);assert.strictEqual(o.how,'gap');assert.ok(o.r<-1)});
test('구간: 라벨이 경계를 넘는 판단은 학습/검증에서 제외',()=>{const P=V.PREREG;assert.strictEqual(V.segOf(P.trainEnd-12*36e5),'embargo');assert.strictEqual(V.segOf(P.trainEnd-24*36e5),'train');assert.strictEqual(V.segOf(P.testStart),'test');assert.strictEqual(V.segOf(P.testEnd-12*36e5),'embargo')});
test('BTC는 상대강도 없음(null): V4P는 BTC 롱 불가, C2는 면제',()=>{const f={name:'BTC',dClose:110,d20:105,d50:100,hClose:110,h20:105,h50:100,atr4h:1,ext:0.5,rs14:null,btcClose:110,btc50:100,volPct:0.5};
  assert.strictEqual(V.MODELS.V4P_PROXY(f),0);assert.strictEqual(V.MODELS.C2_RS_BREADTH(f,{breadth:0.6}),1)});
test('전체 실행: 판단 유보 허용, 결과 구조',()=>{const rows=V.run(data());assert.ok(rows.length>100);const rep=V.report(rows);assert.ok('selected' in rep);
  const z=rows.filter(r=>r.pred.C1_ALIGN_MARKET===0).length;assert.ok(z>0)});
