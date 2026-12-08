'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('./core.js'),P=require('./paper.js'),{createController}=require('./observer.js');
const START=Date.UTC(2026,11,7,12,1),clone=x=>JSON.parse(JSON.stringify(x));
function plan(now,coin='TEST'){
  const signal={coin,side:'L',score:6,criteria:[],asOf:now,closedTimes:Object.fromEntries(Object.entries(C.intervals).map(([iv,ms])=>[iv,Math.floor(now/ms)*ms-1])),q20:100,o20:99.8,atr1h:.5,szDecimals:2,maxLeverage:10,funding:0,fundingObservedAt:now};
  const book={coin,time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]};
  const p=C.buildPlan(signal,book,{},now);assert.ok(p.valid,p.reasons.join(','));return p;
}
function observation(account,time,bid=99.95,ask=99.97,mark=100){
  P.onObservation(account,{book:{coin:'TEST',time,receivedAt:time,bids:[{px:bid,sz:100}],asks:[{px:ask,sz:100}]},markPx:mark,oraclePx:mark,contextReceivedAt:time},time);
}

test('hiding during an in-flight poll prevents that response from opening a position',async()=>{
  let time=START,hidden=false,blocked=false,release;
  const gate=new Promise(resolve=>release=resolve),timers=new Map(),handlers={};let id=0,inFlight=0;
  let persisted={revision:0,payload:null,events:[],scans:[]};
  const store={load:async()=>clone(persisted),save:async(revision,payload,events,scans=[])=>{
    assert.equal(revision,persisted.revision);persisted={revision:revision+1,payload:clone(payload),events:clone(events),scans:[...persisted.scans,...clone(scans)]};return persisted.revision;
  }};
  const controller=createController({
    store,now:()=>time,setTimeout:(fn,ms)=>{timers.set(++id,{fn,at:time+ms});return id;},clearTimeout:n=>timers.delete(n),
    document:{get hidden(){return hidden;},addEventListener:(event,fn)=>handlers[event]=fn},
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);if(blocked){inFlight++;await gate;}
      const data=body.type==='metaAndAssetCtxs'?[{universe:[{name:'TEST'}]},[{markPx:'100',oraclePx:'100'}]]:body.type==='l2Book'?{coin:'TEST',time,levels:[[{px:'99.95',sz:'100'}],[{px:'99.97',sz:'100'}]]}:[];
      return {ok:true,json:async()=>data};
    }
  });
  async function runNext(){
    const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];assert.ok(next);timers.delete(next[0]);time=next[1].at;return next[1].fn();
  }
  await controller.start();const p=plan(time);
  await controller.attachScan({id:'visibility-race',finishedAt:time,selected:{plan:p}});
  await runNext();assert.equal((await controller.exportData()).account.events.filter(e=>e.type==='entry_fill').length,0);
  blocked=true;const polling=runNext();
  while(inFlight<2)await new Promise(resolve=>setImmediate(resolve));
  hidden=true;handlers.visibilitychange();release();await polling;
  const exported=await controller.exportData();
  assert.equal(exported.account.events.filter(e=>e.type==='entry_fill').length,0,'an in-flight response after hide must not create a fill');
  assert.equal(controller.snapshot().running,false);
  assert.equal(controller.snapshot().episodes[0].status,'observation_gap');
});

test('replay rejects or contaminates a journal whose coverage-gap event was stripped',()=>{
  const a=P.createAccount({},START),p=plan(START);P.register(a,p,START);
  observation(a,START+1000);observation(a,START+3000);assert.equal(a.positions.length,1);
  observation(a,START+30000,p.tp1+.1,p.tp1+.12,p.tp1+.11);
  observation(a,START+32000,p.tp1+.1,p.tp1+.12,p.tp1+.11);
  observation(a,START+34000,p.tp2+.1,p.tp2+.12,p.tp2+.11);
  observation(a,START+36000,p.tp2+.1,p.tp2+.12,p.tp2+.11);
  assert.equal(P.summary(a,START+36000).closedConfirmed,0);
  const journal=JSON.parse(P.exportAccount(a));
  journal.events=journal.events.filter(e=>e.type!=='observation_gap').map((e,i)=>({...e,seq:i+1}));
  let replay;
  try{replay=P.importAccount(JSON.stringify(journal),START+36000);}catch(error){return;}
  assert.equal(P.summary(replay,START+36000).closedConfirmed,0,'replay must independently notice missing time coverage');
});
