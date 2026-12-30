'use strict'
const assert=require('node:assert/strict'),P=require('./plus.js'),L=require('./engine.js'),{F}=P,W=42*F
const T=1798588800000 // 2026-12-30 00:00 UTC, 수요일
assert.equal(new Date(T).getUTCDay(),3)
const make=(f,n=400,end=T)=>Array.from({length:n},(_,i)=>{const t=end+(i-n)*F,o=f(i-1),c=f(i);return [t,Math.max(o,c)*1.004,Math.min(o,c)*.996,c,1000+50*(i%7)]})
const up=make(i=>100*Math.exp(i*.002+.01*Math.sin(i/5))),down=make(i=>100*Math.exp(-i*.002+.01*Math.sin(i/5)))
const a=P.levels(up,T+60000),b=P.levels(down,T+60000)
assert.deepEqual(P.marks(a,a.r4*1.001),[true,true,true]);assert.deepEqual(P.marks(a,a.r4*.999),[false,true,true]);assert.equal(P.marks(b,b.close)[1],false);assert.equal(P.marks(b,b.close)[2],false)
// 직전 주는 월요일 00:00 UTC 에 시작해 월요일 00:00 UTC 에 끝난다
const mon=T-2*6*F,w=up.filter(r=>r[0]>=mon-W&&r[0]<mon);assert.equal(new Date(mon).getUTCDay(),1);assert.equal(w.length,42)
assert.equal(a.r4,w.at(-1)[3]+(Math.max(...w.map(r=>r[1]))-Math.min(...w.map(r=>r[2])))*.55)
// 끝나지 않은 봉은 결과에 영향이 없고, 빠진 봉이나 짧은 이력은 계산하지 않는다
assert.deepEqual(P.levels([...up,[T,9999,1,5000,1e9]],T+60000),a)
assert.equal(P.levels(up.filter((_,i)=>i!==200),T+60000),null);assert.equal(P.levels(up.slice(-300),T+60000),null);assert.equal(P.levels(up,T+F+60000),null)
// 가치영역: 모든 거래가 한 구간에 몰리면 상단은 그 구간 바로 위
const box=Array.from({length:360},(_,i)=>[i,i<5?200:110,i<5?100:100,105,i<5?1:1000]);assert(P.vah(box)<=111&&P.vah(box)>=106)
const setup=(coin,sign,base)=>({coin,sign,parts:[20,base-20,0,0,9,9,0],vote:4,rs:.02})
assert.deepEqual(P.candidates([setup('ETH',1,60),setup('HYPE',1,70),setup('SOL',-1,70),setup('BTC',1,55.9),setup('XRP',1,64)]).map(s=>s.coin+s.base),['XRP64','ETH60'])
;(async()=>{
 let n=0;const data={XRP:down,ETH:up,SOL:up},io={now:()=>T+60000,info:async q=>{n++;if(!data[q.req.coin])throw Error('x');return data[q.req.coin].map(r=>({t:r[0],h:''+r[1],l:''+r[2],c:''+r[3],v:''+r[4]}))}},store={}
 const big=[['XRP',70,b.close],['ETH',65,a.r4*1.01],['SOL',60,a.r4*1.01]].map(([coin,base,px])=>({coin,base,px}))
 let r=await L.confirm({io,P,bigs:big,store});assert.equal(r.pick.coin,'ETH');assert.equal(n,2)
 r=await L.confirm({io,P,bigs:big,store});assert.equal(n,2)
 r=await L.confirm({io,P,bigs:[big[0],{coin:'ADA',base:66,px:1}],store});assert.equal(r.pick,null);assert.equal(r.near.coin,'XRP');assert.deepEqual(r.lost,['ADA'])
 r=await L.confirm({io,P,bigs:[],store});assert.equal(r.pick,null);assert.equal(r.near,null)
 assert.equal(L.cost(P.request('ETH',T)),26)
 console.log('PASS plus')
})().catch(e=>{console.error(e);process.exit(1)})
