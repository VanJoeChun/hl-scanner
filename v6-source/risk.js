/* Manual stop cooldown only. No market requests, account connection or order execution. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.HLRisk=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const BAR=900000,DEFAULT_KEY='hl_mobile_v6_manual_stops',SCHEMA=1;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const assert=(ok,why)=>{if(!ok)throw Error(why);};
  const timestamp=x=>Number.isSafeInteger(x)&&x>=0;
  const canonical=e=>JSON.stringify({id:e.id,type:e.type,side:e.side,coin:e.coin,at:e.at,until:e.until});
  function cooldownUntil(at){assert(timestamp(at),'손절 기록 시각 오류');const until=(Math.floor(at/BAR)+2)*BAR;assert(timestamp(until),'손절 기록 시각 범위 오류');return until;}
  function createStore({storage,now=Date.now,key=DEFAULT_KEY}={}){
    const prefix=key+'.event.',nonce=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);
    let counter=0,fault=null,probed=false;const seen=new Map();
    function checkStorage(){assert(typeof key==='string'&&key.length>0&&key.length<200,'손절 저장소 이름 오류');assert(storage&&['getItem','setItem','removeItem','key'].every(k=>typeof storage[k]==='function')&&Number.isSafeInteger(storage.length)&&storage.length>=0,'지속 저장소를 사용할 수 없습니다');}
    function event(value,at){
      assert(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')==='at,coin,id,side,type,until','손절 기록 형식 오류');
      assert(typeof value.id==='string'&&/^[a-zA-Z0-9_-]{1,180}$/.test(value.id)&&value.type==='manual_stop'&&['L','S'].includes(value.side),'손절 기록 방향·ID 오류');
      assert(value.coin===null||typeof value.coin==='string'&&/^[a-zA-Z0-9_.:@-]{1,50}$/.test(value.coin),'손절 기록 종목 오류');
      assert(timestamp(value.at)&&value.at<=at&&value.until===cooldownUntil(value.at),'미래 시각 또는 손상된 손절 기록');
      return {id:value.id,type:value.type,side:value.side,coin:value.coin,at:value.at,until:value.until};
    }
    function read(at){
      assert(timestamp(at),'현재 시각 오류');checkStorage();const merged=new Map();
      const add=value=>{const e=event(value,at),old=merged.get(e.id);assert(!old||canonical(old)===canonical(e),'동일 ID의 손절 기록이 변경되었습니다');merged.set(e.id,e);};
      const raw=storage.getItem(key);
      if(raw!==null){const index=JSON.parse(raw);assert(index&&typeof index==='object'&&!Array.isArray(index)&&Object.keys(index).sort().join(',')==='events,schema'&&index.schema===SCHEMA&&Array.isArray(index.events),'손절 저장 원장 형식 오류');index.events.forEach(add);}
      // Each unique journal key is immutable. A racing tab can overwrite the merged index,
      // but cannot erase another tab's event; the next read unions the entire journal.
      for(let i=0;i<storage.length;i++){
        const name=storage.key(i);if(typeof name!=='string'||!name.startsWith(prefix))continue;
        const rawEvent=storage.getItem(name);assert(rawEvent!==null,'손절 원장 조회 중 기록이 사라졌습니다');const value=JSON.parse(rawEvent);
        assert(name===prefix+value?.id,'손절 원장 키·ID 불일치');add(value);
      }
      for(const [id,old] of seen){const e=merged.get(id);assert(e&&canonical(e)===canonical(old),'이전에 확인한 손절 기록이 삭제·변경되었습니다');}
      for(const [id,e] of merged)seen.set(id,e);
      return [...merged.values()].sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
    }
    function probe(){
      if(probed)return;const name=key+'.probe.'+nonce;
      storage.setItem(name,'ok');assert(storage.getItem(name)==='ok','손절 저장소 쓰기 확인 실패');storage.removeItem(name);probed=true;
    }
    function unavailable(error){fault=fault||String(error?.message||error||'지속 저장소 확인 실패');return {available:false,blockedSides:['L','S'],until:{L:null,S:null},events:clone([...seen.values()].sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id))),reasons:['손절 기록 저장소 확인 실패 · 롱·숏 추천 보류: '+fault]};}
    function state(events,at){
      const until={L:null,S:null};for(const e of events)if(e.until>at)until[e.side]=Math.max(until[e.side]||0,e.until);
      const blockedSides=['L','S'].filter(s=>until[s]!==null);
      return {available:true,blockedSides,until,events:clone(events),reasons:blockedSides.map(s=>(s==='L'?'롱':'숏')+' 수동 손절 후 같은 방향 추천 대기')};
    }
    function getState(at=now()){
      if(fault)return unavailable(fault);
      try{const events=read(at);probe();return state(events,at);}catch(e){return unavailable(e);}
    }
    function recordStop({side,coin=null,at=now()}={}){
      if(fault)return unavailable(fault);
      try{
        const clock=now();read(clock);probe();assert(['L','S'].includes(side)&&timestamp(at)&&at<=clock,'수동 손절 방향·시각 오류');
        const value=event({id:String(at)+'_'+nonce+'_'+(++counter),type:'manual_stop',side,coin,at,until:cooldownUntil(at)},clock),name=prefix+value.id;
        assert(storage.getItem(name)===null,'수동 손절 ID 충돌');storage.setItem(name,canonical(value));assert(storage.getItem(name)===canonical(value),'수동 손절 저장 확인 실패');
        // Read again immediately before persisting, preserving other tabs' latest events.
        const merged=read(clock);storage.setItem(key,JSON.stringify({schema:SCHEMA,events:merged}));
        return state(read(clock),clock);
      }catch(e){return unavailable(e);}
    }
    return {getState,recordStop,key};
  }
  return {BAR,SCHEMA,DEFAULT_KEY,cooldownUntil,createStore};
});
