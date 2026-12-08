'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('./storage.js');

// Deterministic IndexedDB test double, not a browser conformance implementation.
// Requests execute asynchronously in order; transactions see a private snapshot,
// serialize against the same database, and publish all writes only at commit.
// This makes CAS/abort tests meaningful without installing an offline dependency.
function transactionalIDB(){
  const databases=new Map();
  const copy=x=>x===undefined?undefined:structuredClone(x);
  let injected=null;
  function namedError(name,message){const e=new Error(message);e.name=name;return e;}
  function beginNext(record){
    if(record.active||!record.queue.length)return;
    record.active=record.queue.shift();record.active.start();
  }
  class Transaction{
    constructor(record,names,mode){
      this.record=record;this.names=names;this.mode=mode;this.operations=[];
      this.error=null;this.done=false;this.running=false;record.queue.push(this);
      setImmediate(()=>beginNext(record));
    }
    start(){
      this.running=true;this.view=new Map([...this.record.stores].map(([n,store])=>[n,new Map([...store].map(([k,v])=>[k,copy(v)]))]));
      this.pump();
    }
    objectStore(name){
      if(!this.names.includes(name))throw namedError('NotFoundError',name);
      const request=(operation,key,value)=>{
        if(this.done)throw namedError('TransactionInactiveError','Transaction finished');
        if(operation==='add'||operation==='put'){
          if(this.mode!=='readwrite')throw namedError('ReadOnlyError','Readonly transaction');
          value=copy(value);
        }
        const r={};this.operations.push({name,operation,key,value,request:r});return r;
      };
      return {
        get:key=>request('get',key),getAll:()=>request('getAll'),
        add:value=>request('add',undefined,value),put:value=>request('put',undefined,value)
      };
    }
    pump(){
      setImmediate(()=>{
        if(this.done)return;
        if(!this.operations.length){
          if(this.mode==='readwrite')this.record.stores=this.view;
          this.done=true;this.oncomplete?.();this.release();return;
        }
        const op=this.operations.shift(),r=op.request;
        try{
          if(injected&&injected.name===op.name&&injected.operation===op.operation){
            const error=injected.error;injected=null;throw error;
          }
          const store=this.view.get(op.name);
          if(op.operation==='get')r.result=copy(store.get(op.key));
          else if(op.operation==='getAll')r.result=[...store.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,v])=>copy(v));
          else {
            const key=op.value[this.record.keyPaths.get(op.name)];
            if(key===undefined)throw namedError('DataError','Missing primary key');
            if(op.operation==='add'&&store.has(key))throw namedError('ConstraintError','Duplicate key');
            store.set(key,copy(op.value));r.result=key;
          }
          r.onsuccess?.({target:r});
        }catch(error){
          this.error=error;r.error=error;r.onerror?.({target:r});this.onerror?.({target:this});this.abort();return;
        }
        this.pump();
      });
    }
    abort(){
      if(this.done)return;
      this.done=true;
      setImmediate(()=>{this.onabort?.({target:this});this.release();});
    }
    release(){this.record.active=null;beginNext(this.record);}
  }
  function connection(record){
    return {
      createObjectStore(name,{keyPath}){
        if(record.stores.has(name))throw namedError('ConstraintError','Store exists');
        record.stores.set(name,new Map());record.keyPaths.set(name,keyPath);
      },
      transaction(names,mode){return new Transaction(record,names,mode);},
      close(){}
    };
  }
  return {
    open(name,version){
      const request={};
      setImmediate(()=>{
        let record=databases.get(name);
        const upgrade=!record;
        if(!record){record={version,stores:new Map(),keyPaths:new Map(),queue:[],active:null};databases.set(name,record);}
        request.result=connection(record);
        if(upgrade)request.onupgradeneeded?.({target:request});
        request.onsuccess?.({target:request});
      });
      return request;
    },
    failNext(name,operation,errorName='QuotaExceededError'){
      injected={name,operation,error:namedError(errorName,'Injected '+errorName)};
    },
    corrupt(name,key,value){databases.get(S.DB).stores.get(name).set(key,copy(value));}
  };
}

const event=(seq,extra={})=>({seq,type:seq===1?'account_created':'test_event',time:1000+seq,...extra});
const scan=(id='scan-1',extra={})=>({id,startedAt:1000,finishedAt:1100,status:'selected',...extra});
const payload=(extra={})=>({version:'test-v6',initial:200,cash:200,...extra});

test('missing IndexedDB fails closed without inventing an empty persisted account',async()=>{
  await assert.rejects(S.create(undefined).load(),/저장소/);
});

test('new ledger is empty and reload through another connection preserves all records',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  assert.deepEqual(await store.load(),{revision:0,payload:null,scans:[],events:[]});
  const p=payload(),events=[event(1)],scans=[scan()];
  assert.equal(await store.save(0,p,events,scans),1);
  assert.deepEqual(await S.create(idb).load(),{revision:1,payload:p,scans,events});
  const loaded=await store.load();loaded.events[0].type='caller_mutation';loaded.payload.cash=0;
  assert.equal((await store.load()).events[0].type,'account_created');
  assert.equal((await store.load()).payload.cash,200);
});

test('save freezes its input before asynchronous database work and copies nested evidence',async()=>{
  const idb=transactionalIDB(),store=S.create(idb),p=payload({evidence:{bid:100}}),events=[event(1,{evidence:{px:100}})],scans=[scan()];
  const pending=store.save(0,p,events,scans);
  p.evidence.bid=1;events[0].evidence.px=1;scans[0].status='mutated';
  await pending;
  const loaded=await S.create(idb).load();
  assert.equal(loaded.payload.evidence.bid,100);assert.equal(loaded.events[0].evidence.px,100);assert.equal(loaded.scans[0].status,'selected');
});

test('successive commits append events/scans and identical scan replay is idempotent',async()=>{
  const idb=transactionalIDB(),store=S.create(idb),first=scan();
  await store.save(0,payload(),[event(1)],[first]);
  await store.save(1,payload({cash:199}),[event(1),event(2)],[first,scan('scan-2')]);
  const loaded=await store.load();
  assert.equal(loaded.revision,2);assert.equal(loaded.payload.cash,199);
  assert.deepEqual(loaded.events,[event(1),event(2)]);
  assert.deepEqual(loaded.scans,[first,scan('scan-2')]);
});

test('old event mutation, deletion, duplicate sequence and noninteger sequence all abort',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1),event(2)],[scan()]);
  const before=await store.load();
  const attempts=[
    [event(1,{type:'rewritten'}),event(2),event(3)],
    [event(1)],
    [event(1),event(2),event(2)],
    [event(1),event(2),event(3.5)]
  ];
  for(const events of attempts){
    await assert.rejects(store.save(1,payload({cash:999}),events,[scan('new-scan')]),/사건|원장/);
    assert.deepEqual(await store.load(),before);
  }
});

test('stored old event corruption is detected before any new projection is committed',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1)],[scan()]);
  idb.corrupt('events',1,event(1,{type:'externally_corrupted'}));
  await assert.rejects(store.save(1,payload({cash:999}),[event(1),event(2)],[scan('scan-2')]),/보존된 사건/);
  const loaded=await store.load();
  assert.equal(loaded.revision,1);assert.equal(loaded.payload.cash,200);assert.equal(loaded.events.length,1);assert.equal(loaded.scans.length,1);
});

test('same scan ID with changed content aborts all staged events and payload',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1)],[scan()]);
  const before=await store.load();
  await assert.rejects(store.save(1,payload({cash:999}),[event(1),event(2)],[scan('scan-1',{status:'overwritten'}),scan('scan-2')]),/같은 ID/);
  assert.deepEqual(await store.load(),before);
});

test('two conflicting same-ID scans within one batch abort rather than overwrite',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1)]);
  const before=await store.load();
  await assert.rejects(store.save(1,payload({cash:999}),[event(1),event(2)],[scan('new'),scan('new',{status:'conflict'})]));
  assert.deepEqual(await store.load(),before);
});

test('quota failure after staging a new event atomically preserves the prior revision',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1)],[scan()]);
  const before=await store.load();
  idb.failNext('state','put');
  await assert.rejects(store.save(1,payload({cash:999}),[event(1),event(2)],[scan('scan-2')]),error=>error.name==='QuotaExceededError');
  assert.deepEqual(await S.create(idb).load(),before);
  assert.equal(await store.save(1,payload({cash:198}),[event(1),event(2)],[scan('scan-2')]),2);
});

test('failure while adding scan rolls back already staged state and new event',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1)],[scan()]);
  const before=await store.load();
  idb.failNext('scans','add');
  await assert.rejects(store.save(1,payload({cash:999}),[event(1),event(2)],[scan('scan-2')]),error=>error.name==='QuotaExceededError');
  assert.deepEqual(await store.load(),before);
});

test('two tabs racing the same revision have one winner and an explicit stop error for loser',async()=>{
  const idb=transactionalIDB(),tabA=S.create(idb),tabB=S.create(idb);
  const results=await Promise.allSettled([
    tabA.save(0,payload({writer:'A'}),[event(1,{writer:'A'})],[scan('A')]),
    tabB.save(0,payload({writer:'B'}),[event(1,{writer:'B'})],[scan('B')])
  ]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  const loser=results.find(x=>x.status==='rejected');assert.match(loser.reason.message,/다른 탭.*중지/);
  const loaded=await S.create(idb).load();
  assert.equal(loaded.revision,1);assert.equal(loaded.events.length,1);assert.equal(loaded.scans.length,1);
  assert.equal(loaded.events[0].writer,loaded.payload.writer);assert.equal(loaded.scans[0].id,loaded.payload.writer);
});

test('invalid revision, array or scan ID cannot alter the saved ledger',async()=>{
  const idb=transactionalIDB(),store=S.create(idb);
  await store.save(0,payload(),[event(1)]);
  const before=await store.load();
  for(const revision of [-1,.5,Number.MAX_SAFE_INTEGER+1])await assert.rejects(store.save(revision,payload(),[event(1)]),/요청 오류/);
  await assert.rejects(store.save(1,payload(),null),/요청 오류/);
  await assert.rejects(store.save(1,payload(),[event(1)],null),/요청 오류/);
  await assert.rejects(store.save(1,payload(),[event(1),event(2)],[{id:''}]),/ID 오류/);
  assert.deepEqual(await store.load(),before);
});
