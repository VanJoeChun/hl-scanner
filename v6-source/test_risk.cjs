'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Risk=require('./risk.js'),UI=require('./risk_ui.js');
const START=Date.UTC(2026,11,8,17,24),KEY=Risk.DEFAULT_KEY;
function memory(initial={}){
  const data=new Map(Object.entries(initial));let failRead=false,failWrite=false,beforeWrite=null;
  return {get length(){if(failRead)throw Error('storage read denied');return data.size;},key:i=>[...data.keys()][i]??null,getItem(k){if(failRead)throw Error('storage read denied');return data.has(k)?data.get(k):null;},setItem(k,v){if(failWrite)throw Error('quota exceeded');if(beforeWrite)beforeWrite(k,v);data.set(k,String(v));},removeItem:k=>data.delete(k),set failRead(x){failRead=x;},set failWrite(x){failWrite=x;},set beforeWrite(x){beforeWrite=x;},dump:()=>Object.fromEntries(data)};
}
function canonicalEvent(side,at=START,id='known',coin='SOL'){return {id,type:'manual_stop',side,coin,at,until:Risk.cooldownUntil(at)};}
test('cooldown releases only after the next full 15m bar completes, including exact clock edges',()=>{
  const bar=Math.floor(START/Risk.BAR)*Risk.BAR;
  for(const at of [bar,bar+1,bar+Risk.BAR-1])assert.equal(Risk.cooldownUntil(at),bar+2*Risk.BAR);
  assert.equal(Risk.cooldownUntil(bar+Risk.BAR),bar+3*Risk.BAR);
  let now=START;const db=memory(),store=Risk.createStore({storage:db,now:()=>now});
  const after=store.recordStop({side:'S',coin:'SOL'}),until=after.until.S;assert.deepEqual(after.blockedSides,['S']);assert.equal(until,Date.UTC(2026,11,8,17,45));
  now=until-1;assert.deepEqual(store.getState().blockedSides,['S']);now=until;assert.deepEqual(store.getState().blockedSides,[]);
  assert.equal(store.getState().events.length,1);assert.equal(Risk.createStore({storage:db,now:()=>now}).getState().events.length,1);
});
test('same-side stops cover all coins, opposite sides are independent, and later stops extend expiry',()=>{
  let now=START;const store=Risk.createStore({storage:memory(),now:()=>now});
  store.recordStop({side:'S',coin:'SOL'});assert.deepEqual(store.getState().blockedSides,['S']);
  now+=2*60000;store.recordStop({side:'L',coin:'DOGE'});assert.deepEqual(store.getState().blockedSides,['L','S']);
  now=Date.UTC(2026,11,8,17,31);store.recordStop({side:'S',coin:'DOGE'});
  const state=store.getState();assert.equal(state.until.S,Date.UTC(2026,11,8,18));assert.equal(state.until.L,Date.UTC(2026,11,8,17,45));assert.equal(state.events.length,3);
});
test('corrupt index, journal, changed ID, deleted known history and future event all fail closed without overwrite',()=>{
  for(const initial of [{[KEY]:'{broken'}, {[KEY]:JSON.stringify({schema:99,events:[]})}, {[KEY+'.event.known']:'null'}, {[KEY]:JSON.stringify({schema:1,events:[canonicalEvent('L',START+1)]})}]){
    const db=memory(initial),before=db.dump(),store=Risk.createStore({storage:db,now:()=>START}),state=store.getState();assert.equal(state.available,false);assert.deepEqual(state.blockedSides,['L','S']);assert.deepEqual(db.dump(),before);assert.equal(store.recordStop({side:'S'}).available,false);assert.deepEqual(db.dump(),before);
  }
  const db=memory(),store=Risk.createStore({storage:db,now:()=>START}),saved=store.recordStop({side:'S'}).events[0];
  db.setItem(KEY+'.event.'+saved.id,JSON.stringify({...saved,side:'L'}));assert.equal(store.getState().available,false);
  const goneDb=memory(),gone=Risk.createStore({storage:goneDb,now:()=>START}),e=gone.recordStop({side:'L'}).events[0];goneDb.removeItem(KEY);goneDb.removeItem(KEY+'.event.'+e.id);assert.equal(gone.getState().available,false);
});
test('unavailable, read-only, quota and post-init failed writes fail closed and preserve durable history',()=>{
  assert.equal(Risk.createStore({now:()=>START}).getState().available,false);
  const readOnly=memory();readOnly.failWrite=true;assert.equal(Risk.createStore({storage:readOnly,now:()=>START}).getState().available,false);
  const db=memory(),store=Risk.createStore({storage:db,now:()=>START});store.recordStop({side:'L'});const before=db.dump();db.failWrite=true;
  const failure=store.recordStop({side:'S'});assert.equal(failure.available,false);assert.deepEqual(failure.blockedSides,['L','S']);assert.deepEqual(db.dump(),before);
  db.failWrite=false;assert.equal(store.getState().available,false,'write failure stays visible for this controller');
  assert.deepEqual(Risk.createStore({storage:db,now:()=>START}).getState().blockedSides,['L']);
  const readFail=memory(),reader=Risk.createStore({storage:readFail,now:()=>START});assert.equal(reader.getState().available,true);readFail.failRead=true;assert.equal(reader.getState().available,false);
});
test('other-tab updates merge, and racing merged-index overwrite cannot erase immutable stop journals',()=>{
  const db=memory(),a=Risk.createStore({storage:db,now:()=>START}),b=Risk.createStore({storage:db,now:()=>START});
  a.getState();b.getState();a.recordStop({side:'L',coin:'SOL'});b.recordStop({side:'S',coin:'DOGE'});
  assert.equal(a.getState().events.length,2);assert.deepEqual(a.getState().blockedSides,['L','S']);
  // Interleave another tab's stop just before the first tab writes its merged index.
  const raceDb=memory(),first=Risk.createStore({storage:raceDb,now:()=>START}),second=Risk.createStore({storage:raceDb,now:()=>START});first.getState();second.getState();let interleaved=false;
  raceDb.beforeWrite=(key)=>{if(key===KEY&&!interleaved){interleaved=true;second.recordStop({side:'S',coin:'DOGE'});}};
  first.recordStop({side:'L',coin:'SOL'});
  assert.equal(JSON.parse(raceDb.getItem(KEY)).events.length,1,'simulate a last-writer index losing the other tab');
  const fresh=Risk.createStore({storage:raceDb,now:()=>START}).getState();assert.equal(fresh.available,true);assert.equal(fresh.events.length,2);assert.deepEqual(fresh.blockedSides,['L','S']);
});
test('a failed index write retains the stop journal for safe restoration on reload',()=>{
  const db=memory(),store=Risk.createStore({storage:db,now:()=>START});store.getState();db.beforeWrite=(key)=>{if(key===KEY)throw Error('index quota failure');};
  assert.equal(store.recordStop({side:'S'}).available,false);db.beforeWrite=null;
  const restored=Risk.createStore({storage:db,now:()=>START}).getState();assert.equal(restored.available,true);assert.deepEqual(restored.blockedSides,['S']);assert.equal(restored.events.length,1);
});
function uiEnv(search=''){
  let time=START;const db=memory(),handlers={},intervals=[],dispatched=[],nodes=Object.fromEntries(['riskStatus','stopLong','stopShort'].map(id=>[id,{textContent:'',disabled:false,addEventListener:(name,fn)=>{handlers[id+':'+name]=fn;}}]));
  const env={localStorage:db,now:()=>time,location:{search},document:{hidden:false,getElementById:id=>nodes[id]??null,addEventListener:(name,fn)=>{handlers['document:'+name]=fn;}},addEventListener:(name,fn)=>{handlers[name]=fn;},setInterval:(fn)=>{intervals.push(fn);return intervals.length;},clearInterval:()=>{},CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},dispatchEvent:e=>dispatched.push(e)};
  return {env,db,nodes,handlers,intervals,dispatched,set time(x){time=x;}};
}
test('manual UI records now, announces no account connection, invalidates on stop and cooldown expiration',()=>{
  const h=uiEnv(),controller=UI.createController(h.env);assert.equal(controller.getState().available,true);assert.match(h.nodes.riskStatus.textContent,/실제 계좌/);
  h.handlers['stopShort:click']();assert.deepEqual(controller.getState().blockedSides,['S']);assert.equal(controller.getState().events[0].at,START);assert.equal(h.dispatched.at(-1).type,'hl:v6-risk-change');assert.match(h.nodes.riskStatus.textContent,/숏 추천 보류/);
  h.time=Date.UTC(2026,11,8,17,45);h.intervals[0]();assert.deepEqual(controller.getState().blockedSides,[]);assert.equal(h.dispatched.at(-1).detail.source,'timer');
  const other=Risk.createStore({storage:h.db,now:()=>Date.UTC(2026,11,8,17,45)});other.recordStop({side:'L'});h.handlers.storage({key:KEY});assert.deepEqual(controller.getState().blockedSides,['L']);assert.equal(h.dispatched.at(-1).detail.source,'storage');
});
test('demo never accesses persistent storage, records a real stop or makes network calls; missing DOM is safe',()=>{
  const h=uiEnv('?demo=short');Object.defineProperty(h.env,'localStorage',{get(){throw Error('demo touched real storage');}});h.env.fetch=()=>{throw Error('unexpected network');};const controller=UI.createController(h.env);assert.equal(controller.demo,true);assert.deepEqual(controller.getState().events,[]);assert.equal(h.nodes.stopLong.disabled,true);controller.recordStop('S');assert.deepEqual(controller.getState().blockedSides,[]);
  const missing={location:{search:'?demo=none'},document:{getElementById:()=>null},now:()=>START};assert.doesNotThrow(()=>UI.createController(missing));
});
