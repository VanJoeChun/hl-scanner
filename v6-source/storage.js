/* Transactional device-local research ledger. No account identifiers or network I/O. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.HLForwardStorage=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const DB='hl_forward_v6_001',VERSION=1;
  const clone=x=>JSON.parse(JSON.stringify(x));
  function open(indexedDB){
    if(!indexedDB)return Promise.reject(Error('기기 저장소를 사용할 수 없습니다. 모의 관찰을 시작하지 않았습니다.'));
    return new Promise((resolve,reject)=>{const request=indexedDB.open(DB,VERSION);request.onupgradeneeded=()=>{const db=request.result;db.createObjectStore('state',{keyPath:'id'});db.createObjectStore('scans',{keyPath:'id'});db.createObjectStore('events',{keyPath:'seq'});};request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();resolve(db);};request.onerror=()=>reject(request.error||Error('기기 저장소 열기 실패'));request.onblocked=()=>reject(Error('다른 탭에서 저장소를 사용하고 있습니다.'));});
  }
  function create(indexedDB){
    let dbPromise;
    const db=()=>dbPromise||(dbPromise=open(indexedDB));
    async function load(){const connection=await db();return new Promise((resolve,reject)=>{const tx=connection.transaction(['state','scans','events'],'readonly'),s=tx.objectStore('state').get('account'),scans=tx.objectStore('scans').getAll(),events=tx.objectStore('events').getAll();tx.oncomplete=()=>resolve({revision:s.result?.revision||0,payload:s.result?.payload||null,scans:scans.result||[],events:events.result||[]});tx.onerror=()=>reject(tx.error||Error('모의 원장 읽기 실패'));tx.onabort=()=>reject(tx.error||Error('모의 원장 읽기 취소'));});}
    async function save(expectedRevision,payload,events,scans=[]){
      if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||!Array.isArray(events)||!Array.isArray(scans))throw Error('원장 저장 요청 오류');
      const copy=clone({payload,events,scans}),connection=await db();
      return new Promise((resolve,reject)=>{const tx=connection.transaction(['state','events','scans'],'readwrite'),state=tx.objectStore('state'),eventStore=tx.objectStore('events'),scanStore=tx.objectStore('scans');let failure;
        const fail=message=>{failure=Error(message);tx.abort();};
        const read=state.get('account');read.onsuccess=()=>{
          const old=read.result;if((old?.revision||0)!==expectedRevision){fail('다른 탭이 원장을 갱신했습니다. 이 탭의 관찰을 중지합니다.');return;}
          const priorCount=old?.eventCount||0;
          if(copy.events.length<priorCount||copy.events.some((e,i)=>e.seq!==i+1)){fail('원장 사건 순서 오류');return;}
          // Old events are never overwritten. Compare them before committing a projection.
          const prior=eventStore.getAll();prior.onsuccess=()=>{
            if(prior.result.length!==priorCount||prior.result.some((e,i)=>JSON.stringify(e)!==JSON.stringify(copy.events[i]))){fail('보존된 사건과 현재 원장이 다릅니다.');return;}
            for(const e of copy.events.slice(priorCount))eventStore.add(e);
            for(const scan of copy.scans){
              if(typeof scan.id!=='string'||!scan.id){fail('탐색 기록 ID 오류');return;}
              const get=scanStore.get(scan.id);get.onsuccess=()=>{if(get.result){if(JSON.stringify(get.result)!==JSON.stringify(scan))fail('같은 ID의 탐색 기록을 덮어쓸 수 없습니다.');}else scanStore.add(scan);};
            }
            state.put({id:'account',revision:expectedRevision+1,eventCount:copy.events.length,payload:copy.payload});
          };
        };
        tx.oncomplete=()=>resolve(expectedRevision+1);tx.onerror=()=>reject(failure||tx.error||Error('모의 원장 저장 실패'));tx.onabort=()=>reject(failure||tx.error||Error('모의 원장 저장 취소'));
      });
    }
    return {load,save};
  }
  return {create,DB,VERSION};
});
