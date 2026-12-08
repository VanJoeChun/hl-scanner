'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const C=require('./core.js'),P=require('./paper.js'),{analyze,markdown}=require('./analyze_forward.cjs');
const BASE=Date.UTC(2026,0,1,0,1),HOUR=3600000,clone=x=>JSON.parse(JSON.stringify(x));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
function book(time,bid=100,ask=100.02,coin='ETH'){return {coin,time,receivedAt:time,bids:[{px:bid,sz:100}],asks:[{px:ask,sz:100}]};}
function plan(side='L',now=BASE,coin='ETH'){
  const signal={coin,side,score:6,criteria:Array.from({length:6},()=>({pass:true})),asOf:now,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([k,ms])=>[k,Math.floor(now/ms)*ms-1])),q20:100,o20:side==='L'?99:101,atr1h:.5,szDecimals:3,maxLeverage:20,funding:0,fundingObservedAt:now};
  const p=C.buildPlan(signal,side==='L'?book(now,100,100.02,coin):book(now,99.98,100,coin),{capital:200,riskPct:.5,maxLeverage:1},now);assert.ok(p.valid,p.reasons.join(','));return p;
}
function observe(a,time,bid,ask,mark,coin='ETH'){P.onObservation(a,{book:book(time,bid,ask,coin),markPx:mark,oraclePx:mark,contextReceivedAt:time},time);}
function open(a,side='L',now=BASE,coin='ETH'){
  const p=plan(side,now,coin),s=P.register(a,p,now),bid=side==='L'?99.96:100.03,ask=side==='L'?99.97:100.04;
  observe(a,now+1000,bid,ask,100,coin);observe(a,now+3000,bid,ask,100,coin);assert.equal(s.status,'open');return {p,s,pos:a.positions.at(-1)};
}
function stop(a,p,now){const mark=p.stop+(p.side==='L'?-.1:.1);observe(a,now,mark-.01,mark+.01,mark,p.coin);observe(a,now+2000,mark-.01,mark+.01,mark,p.coin);return now+2000;}
function scan(id,s,time,regime='up',status='pending'){
  return {id,record:{id,finishedAt:time,selected:s?{plan:clone(s.plan)}:null,excluded:[],marketContext:{btcDaily:{regime}}},paper:{recordedAt:time,episodeId:s?.id||null,status:s?status:'no_selection'}};
}
function exported(a,time,scans=[]){return {schema:'hl-forward-export-v1',exportedAt:time,protocol:{id:'hl-forward-v5-A-001'},account:JSON.parse(P.exportAccount(a)),observer:{},scans};}

test('raw and combined exports replay at exportedAt; analyzing does not mutate input or use current time',()=>{
  const a=P.createAccount({},BASE),{s}=open(a),data=exported(a,BASE+4000,[scan('first',s,BASE)]),before=JSON.stringify(data);
  const raw=analyze(data),combined=analyze({version:'hl-mobile-v5.0.0',forward:data});assert.deepEqual(raw,combined);assert.equal(JSON.stringify(data),before);
  assert.equal(raw.asOf,BASE+4000);assert.equal(raw.counts.gapEvents,0);assert.equal(raw.counts.openPositions,1);assert.ok(Number.isFinite(raw.account.equity));assert.equal(raw.verdict,'검증 대기');
});

test('protocol, future timestamps and tampered fills are refused by replay',()=>{
  const a=P.createAccount({},BASE);open(a);const data=exported(a,BASE+4000);
  assert.throws(()=>analyze({...data,protocol:{id:'other'}}),/정책/);assert.throws(()=>analyze({...data,exportedAt:BASE}),/future/);
  const bad=clone(data);bad.account.events.find(e=>e.type==='entry_fill').data.price=1;assert.throws(()=>analyze(bad),/mismatch/);
  assert.throws(()=>analyze({...data,account:null}),/원장/);assert.throws(()=>analyze({}),/형식/);
});

test('all scans retain no-selection, paused, busy, dedup and exclusion counts without counting refreshes as trades',()=>{
  const a=P.createAccount({},BASE),s=P.register(a,plan(),BASE),busy=P.register(a,plan('S',BASE,'BTC'),BASE+100);
  const rows=[scan('one',s,BASE,'up'),scan('repeat',s,BASE+200,'down'),scan('busy',busy,BASE+300,'down','skipped'),scan('none',null,BASE+400)];
  rows[3].record.excluded=[{coin:'X',reasons:['spread','distance']}];
  const paused=scan('paused',s,BASE+500);paused.paper={recordedAt:BASE+500,episodeId:null,status:'observer_paused'};rows.push(paused);
  const stale=P.register(a,plan('L',BASE+600,'DOGE'),BASE+600),excluded=scan('excluded',stale,BASE+700,'mixed','skipped');rows.push(excluded);
  // DOGE is also busy, so use a selected scan with no engine episode for excluded linkage.
  excluded.paper.episodeId=null;excluded.paper.status='rejected';
  const r=analyze(exported(a,BASE+1000,rows));assert.equal(r.counts.allScans,6);
  assert.deepEqual(r.counts.scanDisposition,{no_selection:1,paused:1,busy:1,dedup:1,excluded:1,attached:1});
  assert.equal(r.counts.candidateExclusions,1);assert.equal(r.counts.candidateExclusionReasons.spread,1);assert.equal(r.counts.episodes,3);
  assert.equal(r.byBtcDaily.up.episodes,1,'first linked context survives repeat scan');assert.equal(r.byBtcDaily.down.episodes,1);assert.equal(r.byBtcDaily.unknown.episodes,1);
  assert.equal(r.totals.filled,0);assert.equal(r.totals.verifiedNetRMean,null);assert.equal(r.account.initialCapital,200);assert.equal(r.account.equity,200);
});

test('closed long and short trades conserve the200USDC account, costs and episode netR',()=>{
  const a=P.createAccount({},BASE),long=open(a),end1=stop(a,long.p,BASE+6000),short=open(a,'S',end1+1000,'BTC'),end2=stop(a,short.p,end1+7000);
  const r=analyze(exported(a,end2,[scan('long',long.s,BASE,'up'),scan('short',short.s,end1+1000,'down')]));
  assert.equal(r.counts.verifiedClosed,2);assert.equal(r.counts.provisionalClosed,0);assert.equal(r.totals.closed,2);
  near(r.account.knownRealizedNet,r.account.realizedGross-r.account.feesPaid+r.account.fundingCashflow);near(r.account.equity,200+r.account.knownRealizedNet);
  near(r.account.feesPaid,a.fills.reduce((n,f)=>n+f.fee,0));near(r.account.slippageEmbedded,a.fills.reduce((n,f)=>n+f.slippageCost,0));
  near(r.bySide.L.knownRealizedNet+r.bySide.S.knownRealizedNet,r.account.knownRealizedNet);
  for(const e of r.episodes){const s=a.signals.find(s=>s.id===e.id);near(e.net,e.gross-e.fees+e.funding);near(e.netR,e.net/s.executionPlan.estimatedLoss);assert.equal(e.verified,true);}
  assert.match(markdown(r),/검증 대기/);assert.match(markdown(r),/슬리피지를 다시 빼지/);assert.equal(r.account.initialCapital,200);
});

test('zero-rate estimated funding, unresolved funding and observation gaps never become verified closes',()=>{
  const start=Date.UTC(2026,0,1,0,59,50),hour=Math.ceil(start/HOUR)*HOUR;
  for(const estimate of [false,true]){
    const a=P.createAccount({},start),{p,s}=open(a,'L',start);observe(a,hour+100,100,100.02,100);
    if(estimate)P.applyFunding(a,{coin:'ETH',time:hour,fundingRate:0},{price:100,time:hour,kind:'near_boundary_observation'},hour+200);
    const end=stop(a,p,hour+1000),r=analyze(exported(a,end,[scan('hour',s,start,'mixed')]));
    assert.equal(r.counts.verifiedClosed,0);assert.equal(r.counts.provisionalClosed,1);assert.equal(r.episodes[0].verified,false);assert.equal(r.totals.verifiedNetRMean,null);
    if(estimate){assert.equal(r.counts.fundingEstimated,1);assert.equal(r.account.netStatus,'estimated_funding');assert.ok(r.episodes[0].reasons.includes('funding_estimated'));}
    else{assert.equal(r.counts.fundingMissing,1);assert.equal(r.account.totalNet,null);assert.ok(r.episodes[0].reasons.includes('funding_unknown'));}
  }
  const a=P.createAccount({},BASE),{p,s}=open(a),end=stop(a,p,BASE+30000),r=analyze(exported(a,end,[scan('gap',s,BASE)]));
  assert.equal(r.counts.verifiedClosed,0);assert.equal(r.counts.provisionalClosed,1);assert.ok(r.counts.gapEvents>0);
});

test('as-of expiry and absent market context are explicit; corrupt scan linkage is rejected',()=>{
  const a=P.createAccount({},BASE),s=P.register(a,plan(),BASE),row=scan('x',s,BASE);delete row.record.marketContext;
  const r=analyze(exported(a,BASE+31000,[row]));assert.equal(r.episodes[0].status,'observation_gap');assert.equal(r.byBtcDaily.unknown.episodes,1);assert.equal(r.counts.verifiedClosed,0);
  const bad=exported(a,BASE+1000,[clone(row)]);bad.scans[0].paper.episodeId='missing';assert.throws(()=>analyze(bad),/연결/);
  const duplicated=exported(a,BASE+1000,[row,row]);assert.throws(()=>analyze(duplicated),/중복/);
});

test('CLI writes JSON and Korean Markdown once and refuses either existing output before creating its companion',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hl-forward-analysis-'));
  try{
    const input=path.join(dir,'input.json'),prefix=path.join(dir,'report'),script=path.join(__dirname,'analyze_forward.cjs');fs.writeFileSync(input,JSON.stringify(exported(P.createAccount({},BASE),BASE)));
    const run=out=>spawnSync(process.execPath,[script,input,'--out',out],{encoding:'utf8'});
    assert.equal(run(prefix).status,0);assert.equal(JSON.parse(fs.readFileSync(prefix+'.json','utf8')).counts.allScans,0);assert.match(fs.readFileSync(prefix+'.md','utf8'),/검증 대기/);
    const original=fs.readFileSync(prefix+'.json','utf8');assert.notEqual(run(prefix).status,0);assert.equal(fs.readFileSync(prefix+'.json','utf8'),original);
    for(const extension of ['.json','.md']){const p=path.join(dir,'existing'+extension.replace('.',''));fs.writeFileSync(p+extension,'preserve');const result=run(p);assert.notEqual(result.status,0);assert.match(result.stderr,/덮어쓸 수 없습니다/);assert.equal(fs.readFileSync(p+extension,'utf8'),'preserve');assert.equal(fs.existsSync(p+(extension==='.json'?'.md':'.json')),false);}
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
