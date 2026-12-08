'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const S=require('./selection.js');
const NOW=1000000;
function candidate(coin='X',overrides={}){
  const signal={coin,side:'L',score:6,asOf:NOW-1000,fundingObservedAt:NOW,atr1h:1,criteria:Array.from({length:6},(_,i)=>({name:String(i),pass:true}))};
  const plan={valid:true,coin,side:'L',entry:100,stop:99,tp1:101,tp2:103,qty:1,estimatedLoss:1.2,expiresAt:NOW+1800000,signal,book:{coin,time:NOW,receivedAt:NOW,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]}};
  return {signal,plan,volume24h:10000000,...overrides};
}
function prices(c,bid,ask){c.plan.book.bids[0].px=bid;c.plan.book.asks[0].px=ask;return c;}
test('selects one long with disclosed near-entry waiting state, and can select short symmetrically',()=>{
  const x=candidate(),r=S.rankCandidates([x],NOW);assert.equal(r.selected.plan.coin,'X');assert.equal(r.selected.selection.ready,false);assert.equal(r.ranked.length,1);
  const y=candidate('Y');y.plan.side=y.signal.side=y.plan.signal.side='S';y.plan.stop=101;y.plan.tp1=99;y.plan.tp2=97;
  prices(y,100.01,100.03);const t=S.rankCandidates([y],NOW);assert.equal(t.selected.plan.side,'S');assert.equal(t.selected.selection.ready,true);
});
test('no forced pick when stale, expired, incomplete or invalid',()=>{
  const old=candidate('OLD');old.plan.book.time=NOW-2501;
  const future=candidate('FUTURE');future.plan.book.time=NOW+1001;
  const expired=candidate('EXPIRED');expired.plan.expiresAt=NOW;
  const fund=candidate('FUND');fund.plan.signal.fundingObservedAt=NOW-15001;
  const fail=candidate('FIVE');fail.plan.signal.score=5;
  const bad=candidate('BAD');bad.plan.valid=false;
  const r=S.rankCandidates([old,future,expired,fund,fail,bad],NOW);assert.equal(r.selected,null);assert.equal(r.excluded.length,6);
});
test('spread over10bp and distance beyond0.25ATR are rejected, with explicit reasons',()=>{
  const wide=prices(candidate('WIDE'),99.9,100.1),far=prices(candidate('FAR'),100.29,100.31);
  const r=S.rankCandidates([wide,far],NOW);assert.equal(r.selected,null);assert.match(r.excluded[0].reasons.join(','),/스프레드/);assert.match(r.excluded[1].reasons.join(','),/0.25 ATR/);
});
test('distance then spread then volume then symbol determines ranking without a confidence score',()=>{
  const closest=prices(candidate('CLOSE'),99.99,100);
  const tight=prices(candidate('TIGHT'),100,100.01);
  const big=prices(candidate('BIG',{volume24h:2e7}),99.99,100.01);
  const a=candidate('A'),z=candidate('Z');
  const r=S.rankCandidates([z,a,big,tight,closest],NOW);assert.deepEqual(r.ranked.map(x=>x.plan.coin),['CLOSE','TIGHT','BIG','A','Z']);assert.equal('confidence' in r.selected.selection,false);
});
test('stops and missed first targets exclude both long and short even when close to entry',()=>{
  const stop=prices(candidate('STOP'),99.89,99.91);stop.plan.stop=99.9;
  const tp=prices(candidate('TP'),100.09,100.11);tp.plan.tp1=100.08;
  const sh=prices(candidate('SHORTSTOP'),100.09,100.11);sh.plan.side=sh.signal.side=sh.plan.signal.side='S';sh.plan.stop=100.1;sh.plan.tp1=99;sh.plan.tp2=97;
  const r=S.rankCandidates([stop,tp,sh],NOW);assert.equal(r.selected,null);assert.match(r.excluded[0].reasons.join(','),/손절/);assert.match(r.excluded[1].reasons.join(','),/익절/);assert.match(r.excluded[2].reasons.join(','),/손절/);
});
test('selection does not mutate immutable plan or candidate evidence',()=>{
  const c=candidate(),before=JSON.stringify(c);Object.freeze(c.plan.signal);Object.freeze(c.plan);Object.freeze(c);
  const r=S.rankCandidates([c],NOW);assert.equal(JSON.stringify(c),before);assert.equal(r.selected.plan,c.plan);assert.ok(r.selected.selection);assert.notEqual(r.selected,c);
});
