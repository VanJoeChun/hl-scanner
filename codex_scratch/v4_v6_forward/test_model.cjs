'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path');
const scanner=process.env.HL_COMPARE_SCANNER_DIR?path.resolve(process.env.HL_COMPARE_SCANNER_DIR):path.resolve(__dirname,'../../hl_scanner/v6');
const C=require(path.join(scanner,'core.js')),T=require(path.join(scanner,'timing.js')),P=require(path.join(scanner,'paper.js')),X=require(path.join(scanner,'comparison.js')),M=require('./model.cjs');
const MIN=60000,BAR=15*MIN,HOUR=60*MIN,BASE=Date.UTC(2026,11,9,12,10,5),HASHES={fixture:'a'.repeat(64)},clone=x=>JSON.parse(JSON.stringify(x));
function bars(ms,n,at,side,coin){const end=Math.floor(at/ms)*ms,d=side==='L'?1:-1;return Array.from({length:n},(_,i)=>{const c=100+d*i*.1;return {t:end-(n-i)*ms,T:end-(n-i-1)*ms-1,o:c,h:c+.02,l:c-.02,c,v:1,s:coin};});}
function pick(coin='ALT',side='L',at=BASE){
 const signal={coin,side,score:6,criteria:Array.from({length:6},(_,i)=>({name:String(i),pass:true})),asOf:at,closedAt:Math.floor(at/BAR)*BAR-1,closedTimes:Object.fromEntries(['15m','1h','4h','1d'].map(k=>[k,Math.floor(at/C.intervals[k])*C.intervals[k]-1])),timingExpiresAt:(Math.floor(at/MIN)+1)*MIN,q20:100,o20:side==='L'?99.8:100.2,atr1h:.5,szDecimals:3,maxLeverage:20,funding:0,fundingObservedAt:at};
 const book={coin,time:at,receivedAt:at,bids:[{px:side==='L'?100:99.98,sz:100}],asks:[{px:side==='L'?100.02:100,sz:100}]};
 const plan=C.buildPlan(signal,book,{capital:200,riskPct:.5,maxLeverage:1},at);assert.ok(plan.valid,plan.reasons.join('; '));
 const timing=T.assess({coin,side,coinRows:bars(MIN,31,at,side,coin),btcRows:bars(MIN,31,at,side,'BTC'),quarterRows:bars(BAR,2,at,side,coin),asOf:at,risk:{available:true,blockedSides:[],until:{L:null,S:null}}});
 assert.equal(timing.status,'eligible');return {signal,plan,timing,volume24h:10000000};
}
function scan(at=BASE,baseline=pick('ALT','L',at),candidate=pick('ALT','L',at),extra={}){return {id:'scan-'+at,asOf:at-1,decisionAt:at+10,finishedAt:at+20,status:'selected',baselineStatus:baseline?'selected':'wait',candidateStatus:candidate?'selected':'wait',baselineSelected:baseline,candidateSelected:candidate,candidates:[baseline,candidate].filter(Boolean),errors:[],primaryEligible:true,...extra};}
function fresh(at=BASE,record=scan(at)){const s=M.createState(HASHES,at);M.register(s,record,at+20);return s;}
function observe(s,at,bid,ask,mark=100,coin='ALT'){M.observe(s,{book:{coin,time:at,receivedAt:at,bids:[{px:bid,sz:100}],asks:[{px:ask,sz:100}]},markPx:mark,oraclePx:mark,contextReceivedAt:at},at);}
function open(s,at=BASE,side='L',coin='ALT'){const bid=side==='L'?99.96:100.03,ask=side==='L'?99.97:100.04;observe(s,at+1000,bid,ask,100,coin);observe(s,at+3000,bid,ask,100,coin);return s;}
function stopBoth(s,at=BASE,side='L',coin='ALT'){const px=side==='L'?98.8:101.2;observe(s,at+6000,px-.01,px+.01,px,coin);observe(s,at+8000,px-.01,px+.01,px,coin);return at+8000;}
function sealed(s){M.seal(s);assert.equal(M.validateState(s,HASHES),s);return s;}

test('same common opportunity preserves different winners, all four independent arms and immutable input',()=>{
 const record=scan(BASE,pick('ALT'),pick('BETA')),before=clone(record),s=fresh(BASE,record);
 assert.deepEqual(record,before);record.baselineSelected.plan.entry=1;
 assert.equal(s.opportunities[0].scan.baselineSelected.plan.entry,100);assert.deepEqual(M.activeCoins(s),['ALT','BETA']);
 for(const model of ['v4','v6']){assert.equal(s.comparisons[model].pairs.length,1);for(const key of ['baseline','candidate'])assert.equal(s.comparisons[model].pairs[0][key].cash,200);}
 const rows=M.results(s,BASE+20);assert.equal(rows[0].v4.coin,'ALT');assert.equal(rows[0].v6.coin,'BETA');assert.equal(rows[0].primaryEligible,true);sealed(s);
});

test('a known wait keeps the withheld baseline trade; unavailable is never zero cash profit',()=>{
 const s=fresh(BASE,scan(BASE,pick(),null));open(s);const end=stopBoth(s);const row=M.results(s,end)[0];
 assert.equal(row.v6.choice,'wait');assert.equal(row.v6.primary.netR,0);assert.equal(row.v6.primary.eligibleForComparison,true);
 assert.equal(row.v4.primary.status,'closed');assert.ok(row.v4.primary.netR<0);assert.equal(M.summarize(s,end).primaryComparableOpportunities,1);sealed(s);
 const at=BASE+BAR,s2=fresh(at,scan(at,null,null,{status:'failed',baselineStatus:'unavailable',candidateStatus:'unavailable',errors:[{error:'network'}],primaryEligible:false})),r=M.results(s2,at+20)[0];
 assert.equal(r.v4.primary.netR,null);assert.equal(r.v6.primary.netR,null);assert.equal(r.v6.primary.eligibleForComparison,false);assert.equal(M.summarize(s2,at+20).primaryComparableOpportunities,0);sealed(s2);
});

test('partial source coverage retains diagnostic modeled cash but excludes both primary arms',()=>{
 const s=fresh(BASE,scan(BASE,pick(),null,{errors:[{coin:'OTHER',error:'missing daily'}],primaryEligible:false}));open(s);const end=stopBoth(s),row=M.results(s,end)[0];
 assert.equal(row.primaryEligible,false);assert.ok(row.v4.primary.netR<0);assert.equal(row.v6.primary.netR,0);
 for(const m of ['v4','v6'])assert.equal(row[m].primary.eligibleForComparison,false);
 assert.equal(M.summarize(s,end).primaryComparableOpportunities,0);sealed(s);
});

test('15-minute slot dedup and compacted recommendation dedup survive restart without new trades',()=>{
 const s=fresh(),original=s.opportunities[0],same=M.register(s,scan(BASE+1000,pick('OTHER','L',BASE+1000),null),BASE+1020);
 assert.equal(same,original);assert.equal(s.opportunities.length,1);assert.equal(s.comparisons.v4.pairs.length,1);sealed(s);
 const restored=clone(s);assert.equal(M.validateState(restored,HASHES),restored);
 assert.equal(M.register(restored,scan(BASE+2000),BASE+2020).id,original.id);assert.equal(restored.opportunities.length,1);sealed(restored);
});

test('both model arms enforce the same next-minute expiry and never invent a later fill',()=>{
 const at=Math.floor(BASE/MIN)*MIN+55000,s=fresh(at,scan(at)),end=(Math.floor(at/MIN)+1)*MIN;
 for(const model of ['v4','v6'])for(const arm of ['baseline','candidate'])assert.equal(s.comparisons[model].pairs[0][arm].signals[0].expiresAt,end);
 observe(s,at+1000,99.96,99.97);observe(s,end+1000,99.96,99.97);
 for(const model of ['v4','v6'])for(const arm of ['baseline','candidate']){const a=s.comparisons[model].pairs[0][arm];assert.equal(a.signals[0].status,'unfilled');assert.equal(a.fills.length,0);}
 const rows=M.results(s,end+1000);assert.equal(rows[0].v4.primary.netR,0);assert.equal(rows[0].v6.secondary.netR,0);sealed(s);
});

for(const side of ['L','S'])test(`${side} actual shared observations open and close both models with costs and replay`,()=>{
 const s=fresh(BASE,scan(BASE,pick('ALT',side),pick('ALT',side)));open(s,BASE,side);
 for(const model of ['v4','v6'])for(const key of ['baseline','candidate'])assert.equal(s.comparisons[model].pairs[0][key].signals[0].status,'open');
 const end=stopBoth(s,BASE,side),row=M.results(s,end)[0];
 assert.ok(row.v4.primary.netR<0);assert.ok(row.v6.primary.netR<0);assert.equal(row.v4.primary.netR,row.v6.primary.netR);
 for(const model of ['v4','v6'])for(const key of ['baseline','candidate']){const a=s.comparisons[model].pairs[0][key];assert.equal(a.signals[0].status,'closed');assert.equal(a.fills.length,2);assert.ok(a.fees>0);assert.ok(Math.abs(a.cash-(200+a.gross-a.fees+a.funding))<1e-8);}
 sealed(s);const copy=clone(s);assert.equal(M.validateState(copy,HASHES),copy);
});

test('a restart gap cancels pending entries; an open path gap cannot become comparison profit',()=>{
 const pending=fresh();M.markGap(pending,'runner_handoff',BASE+1000);observe(pending,BASE+3000,99.96,99.97);
 const r=M.results(pending,BASE+3000)[0];assert.equal(r.v4.primary.status,'observation_gap');assert.equal(r.v4.primary.netR,null);assert.equal(r.v6.secondary.netR,null);sealed(pending);
 const opened=open(fresh());M.markGap(opened,'runner_handoff',BASE+4000);const end=stopBoth(opened),out=M.results(opened,end)[0];
 assert.equal(out.v4.primary.status,'closed');assert.equal(out.v4.primary.netR,null);assert.equal(out.v4.primary.eligibleForComparison,false);assert.ok(out.v4.primary.knownRealizedNet<0);sealed(opened);
});

test('a local quote gap marks only its coin while a shared/session gap still marks both',()=>{
 const s=fresh(BASE,scan(BASE,pick('ALT'),pick('BETA')));
 observe(s,BASE+1000,99.96,99.97,100,'ALT');observe(s,BASE+3000,99.96,99.97,100,'ALT');
 observe(s,BASE+3500,99.96,99.97,100,'BETA');observe(s,BASE+5500,99.96,99.97,100,'BETA');
 M.markGap(s,'coin_book_unavailable',BASE+6000,'ALT');
 assert.ok(s.comparisons.v4.pairs[0].baseline.signals[0].invalidReasons.includes('coin_book_unavailable'));
 assert.deepEqual(s.comparisons.v6.pairs[0].baseline.signals[0].invalidReasons,[]);
 observe(s,BASE+8000,98.79,98.81,98.8,'BETA');observe(s,BASE+10000,98.79,98.81,98.8,'BETA');
 observe(s,BASE+11000,98.79,98.81,98.8,'ALT');observe(s,BASE+13000,98.79,98.81,98.8,'ALT');
 const row=M.results(s,BASE+13000)[0];assert.equal(row.v4.primary.netR,null);assert.ok(Number.isFinite(row.v6.primary.netR));assert.equal(row.v6.primary.eligibleForComparison,true);sealed(s);
 const shared=open(fresh());M.markGap(shared,'shared_context_unavailable',BASE+4000);for(const model of ['v4','v6'])assert.ok(shared.comparisons[model].pairs[0].baseline.signals[0].invalidReasons.includes('shared_context_unavailable'));sealed(shared);
});

test('funding unknown stays null, resolved estimates are modeled-usable but never strictly observed settlements',()=>{
 const at=Date.UTC(2026,11,9,12,59,50),hour=Math.ceil(at/HOUR)*HOUR,s=fresh(at,scan(at));open(s,at);
 observe(s,hour+100,99.96,99.97,100);observe(s,hour+1000,98.79,98.81,98.8);observe(s,hour+3000,98.79,98.81,98.8);
 assert.equal(M.fundingNeeds(s).length,4);let row=M.results(s,hour+3000)[0];assert.equal(row.v4.primary.netR,null);assert.equal(row.v6.secondary.netR,null);assert.equal(row.v4.primary.status,'funding_unknown');
 assert.equal(M.applyFunding(s,{coin:'ALT',time:hour,fundingRate:null},{price:100,time:hour,kind:'near_boundary_observation'},hour+3100),0);assert.equal(M.fundingNeeds(s).length,4);
 assert.equal(M.applyFunding(s,{coin:'ALT',time:hour,fundingRate:'.0001',observedAt:hour+3200},{coin:'ALT',hour,price:100,time:hour,kind:'near_boundary_observation'},hour+3300),4);
 row=M.results(s,hour+3300)[0];assert.ok(Number.isFinite(row.v4.primary.netR));assert.equal(row.v4.primary.modelEstimatedFunding,true);assert.equal(row.v4.primary.provisional,true);assert.equal(row.v4.primary.eligibleForComparison,true);assert.equal(row.v4.primary.strictObservedEligible,false);
 const summary=M.summarize(s,hour+3300);assert.equal(summary.primaryComparableOpportunities,1);assert.equal(summary.strictObservedComparableOpportunities,0);assert.equal(summary.models.v4.primary.observedClosed,0);assert.equal(summary.models.v4.primary.modelEstimatedClosed,1);sealed(s);
});

test('unsealed mutations, source changes, checksum edits and resealed false projections are rejected',()=>{
 const s=fresh();M.tick(s,BASE+1000);assert.throws(()=>M.validateState(s,HASHES),/not sealed/);sealed(s);
 assert.throws(()=>M.validateState(s,{fixture:'b'.repeat(64)}),/source hashes changed/);
 const changed=clone(s);changed.opportunities[0].scanId='tamper';assert.throws(()=>M.validateState(changed,HASHES),/checksum/);
 const projection=clone(s);projection.comparisons.v4.pairs[0].baseline.cash=199;M.seal(projection);assert.throws(()=>M.validateState(projection,HASHES),/projection/);
 const evidence=clone(s);evidence.opportunities[0].scan.errors.push({error:'modified'});M.seal(evidence);assert.throws(()=>M.validateState(evidence,HASHES),/identity\/evidence/);
});

test('forged v6 eligible labels and mismatched shared policy never register',()=>{
 const s=M.createState(HASHES,BASE),bad=scan();bad.candidateSelected.timing=clone(bad.candidateSelected.timing);bad.candidateSelected.timing.evidence.coin.rows.pop();
 assert.throws(()=>M.register(s,bad,BASE+20),/does not replay/);assert.equal(s.opportunities.length,0);
 const changed=scan();changed.baselineSelected.plan.settings.riskPct=1;assert.throws(()=>M.register(s,changed,BASE+20),/fixed paper policy/);assert.equal(s.opportunities.length,0);
});

test('fully terminal accounts compact only after an immutable archive acknowledgment; results and replay survive',()=>{
 const s=open(fresh()),end=stopBoth(s),before=M.results(s,end),archives=[];
 assert.equal(M.compact(s,input=>{archives.push(input);return {path:'archives/'+input.model+'.json.gz',sha256:'c'.repeat(64)};},end),2);
 assert.equal(s.comparisons.v4.pairs.length,0);assert.equal(s.comparisons.v6.pairs.length,0);assert.equal(archives.length,2);
 for(const model of ['v4','v6']){assert.equal(M.results(s,end)[0][model].primary.netR,before[0][model].primary.netR);assert.equal(s.finalized[model][archives.find(a=>a.model===model).pair.id].summaryHash.length,64);}
 sealed(s);const restored=clone(s);M.validateState(restored,HASHES);
 // A same-key source can be linked diagnostically after compaction but not opened twice.
 const later=BASE+BAR,oldPick=pick(),record=scan(later,oldPick,null);record.baselineSelected.plan.signal.asOf=later;record.baselineSelected.plan.signal.timingExpiresAt=(Math.floor(later/MIN)+1)*MIN;record.baselineSelected.plan.expiresAt=record.baselineSelected.plan.signal.timingExpiresAt;
 M.register(restored,record,later+20);assert.equal(restored.opportunities[1].choices.v4.reusedPair,true);assert.equal(restored.comparisons.v4.pairs.length,0);sealed(restored);
 const broken=clone(s),f=Object.values(broken.finalized.v4)[0];f.summary.primary.netR=100;M.seal(broken);assert.throws(()=>M.validateState(broken,HASHES),/finalized/);
});

test('open or unresolved-funding pairs remain live and cannot be compacted',()=>{
 const s=open(fresh());let calls=0;assert.equal(M.compact(s,()=>{calls++;return {path:'bad',sha256:'d'.repeat(64)};},BASE+3000),0);assert.equal(calls,0);sealed(s);
 const at=Date.UTC(2026,11,9,12,59,50),hour=Math.ceil(at/HOUR)*HOUR,u=open(fresh(at,scan(at)),at);observe(u,hour+100,99.96,99.97);observe(u,hour+1000,98.79,98.81,98.8);observe(u,hour+3000,98.79,98.81,98.8);
 assert.equal(M.compact(u,()=>{calls++;return {path:'bad',sha256:'d'.repeat(64)};},hour+3000),0);assert.equal(calls,0);sealed(u);
});
