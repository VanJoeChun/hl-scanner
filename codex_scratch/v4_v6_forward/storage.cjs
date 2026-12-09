'use strict';
// Atomic checkpoint envelope, alternating ledgers, and shared observed-price evidence.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const clone=x=>JSON.parse(JSON.stringify(x)),assert=(v,m)=>{if(!v)throw Error(m);};
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const digest=x=>crypto.createHash('sha256').update(Buffer.isBuffer(x)?x:typeof x==='string'?x:JSON.stringify(canonical(x))).digest('hex');
function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const t=file+'.tmp-'+crypto.randomUUID(),fd=fs.openSync(t,'wx',0o600);try{fs.writeFileSync(fd,Buffer.isBuffer(value)?value:JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(t,file);}
function createStorage({dir,X,failpoint=()=>{}}){
  const base=path.resolve(dir),checkpoint=path.join(base,'state.json');let previousRefs={},pendingRefs={},generation=0,shared=new Map();
  function safe(rel){assert(typeof rel==='string'&&/^(ledgers|observations|opportunities|archives|candles)\/[A-Za-z0-9/_.-]+$/.test(rel)&&!rel.split('/').includes('..'),'Unsafe evidence path');const p=path.resolve(base,rel);assert(p.startsWith(base+path.sep),'Evidence escapes data directory');return p;}
  function compressed(rel,value,{immutable=false}={}){const bytes=zlib.gzipSync(JSON.stringify(value)),file=safe(rel);if(immutable&&fs.existsSync(file)){const existing=fs.readFileSync(file),decoded=JSON.parse(zlib.gunzipSync(existing,{maxOutputLength:80*1024*1024}));assert(digest(decoded)===digest(value),'Immutable evidence conflict');return {path:rel,sha256:digest(existing)};}atomic(file,bytes);return {path:rel,sha256:digest(bytes)};}
  function readCompressed(ref){assert(ref&&typeof ref.sha256==='string','Missing evidence digest');const bytes=fs.readFileSync(safe(ref.path));assert(digest(bytes)===ref.sha256,'Evidence checksum mismatch: '+ref.path);return JSON.parse(zlib.gunzipSync(bytes,{maxOutputLength:80*1024*1024}));}
  function chunk(rel){if(shared.has(rel))return shared.get(rel);const file=safe(rel),data=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{schema:'shared-observations-001',records:{}};assert(data.schema==='shared-observations-001'&&data.records&&typeof data.records==='object','Invalid shared observations');const out={data,dirty:false};shared.set(rel,out);return out;}
  function storeObservation(data,time){const day=new Date(time).toISOString().slice(0,10),slot=Math.floor(time/900000),rel='observations/'+day+'/'+slot+'.json',id=digest(data),c=chunk(rel);if(c.data.records[id])assert(digest(c.data.records[id])===id,'Corrupt shared observation');else{c.data.records[id]=clone(data);c.dirty=true;}return {path:rel,id};}
  function observation(ref){const value=chunk(ref.path).data.records[ref.id];assert(value&&digest(value)===ref.id,'Missing/corrupt referenced observation');return clone(value);}
  function ledger(model,pairId,arm,raw){
    const key=model+'|'+pairId+'|'+arm,old=previousRefs[key],decodedSha256=digest(raw);
    if(old&&old.decodedSha256===decodedSha256){pendingRefs[key]=old;return clone(old);}
    const parsed=JSON.parse(raw);assert(typeof parsed.version==='string'&&Array.isArray(parsed.events),'Invalid engine event ledger');
    const encoded={version:parsed.version,events:parsed.events.map(e=>e.type==='observation'?{...e,data:{$observation:storeObservation(e.data,e.time)}}:e)};
    const parity=old?1-old.parity:0,rel='ledgers/'+model+'/'+digest(pairId).slice(0,40)+'-'+arm+'-'+parity+'.json.gz',ref={...compressed(rel,encoded),decodedSha256,parity,eventCount:parsed.events.length};
    pendingRefs[key]=ref;return clone(ref);
  }
  function hydrateLedger(ref){const encoded=readCompressed(ref);assert(typeof encoded.version==='string'&&Array.isArray(encoded.events),'Invalid encoded ledger');const raw=JSON.stringify({version:encoded.version,events:encoded.events.map(e=>e.type==='observation'&&e.data?.$observation?{...e,data:observation(e.data.$observation)}:e)});assert(digest(raw)===ref.decodedSha256,'Decoded ledger checksum mismatch');return raw;}
  function encodeComparison(model,value){const out=X.exportState(value);for(const p of out.pairs)for(const arm of ['baseline','candidate'])if(p[arm])p[arm]={$ledger:ledger(model,p.id,arm,p[arm])};return out;}
  function hydrateComparison(model,value,at){const out=clone(value);for(const p of out.pairs)for(const arm of ['baseline','candidate'])if(p[arm]){const ref=p[arm].$ledger;assert(ref,'Missing account ledger reference');previousRefs[model+'|'+p.id+'|'+arm]=ref;p[arm]=hydrateLedger(ref);}return X.importState(out,at);}
  function begin(){pendingRefs={...previousRefs};}
  function archivePair({model,pair,summary,now}){
    assert(['v4','v6'].includes(model),'Invalid archive model');const encoded=encodeComparison(model,{protocol:clone(X.PROTOCOL),createdAt:pair.createdAt,pairs:[pair]}),value={schema:'finalized-pair-001',model,pairId:pair.id,at:now,summary,comparison:encoded},rel='archives/'+model+'-'+digest(value)+'.json.gz';return compressed(rel,value,{immutable:true});
  }
  function flushShared(){for(const [rel,c] of shared)if(c.dirty){atomic(safe(rel),c.data);c.dirty=false;}}
  function verifyArchives(s){for(const m of ['v4','v6'])for(const f of Object.values(s.finalized?.[m]||{})){const value=readCompressed(f.archive);assert(value.schema==='finalized-pair-001'&&value.model===m&&value.pairId===f.pairId&&digest(value.summary)===digest(f.summary),'Finalized archive disagrees with summary');}}
  function freezeCandles(cache){return Object.fromEntries(Object.entries(cache).map(([key,value])=>{const frame={schema:value.schema,coin:value.coin,interval:value.interval,rows:value.rows},ref=compressed('candles/'+digest(frame)+'.json.gz',frame,{immutable:true});return [key,{...ref,savedAt:value.savedAt,fullFetchedAt:value.fullFetchedAt}];}));}
  function verifyCandles(s){const seen=new Set();for(const o of s.opportunities)for(const [key,ref] of Object.entries(o.scan.candleCacheEvidenceRefs||{})){if(seen.has(ref.path))continue;seen.add(ref.path);const v=readCompressed(ref);assert(v&&key===v.coin+'|'+v.interval&&Array.isArray(v.rows),'Frozen candle evidence mismatch');}}
  function save(s){
    assert(s.modelDirty===false,'Seal model before checkpoint');
    const encoded={...s,comparisons:Object.fromEntries(['v4','v6'].map(m=>[m,encodeComparison(m,s.comparisons[m])])),opportunities:s.opportunities.map(o=>{const rel='opportunities/'+digest(o)+'.json.gz';return {$opportunity:compressed(rel,o,{immutable:true})};})};
    flushShared();failpoint('before_envelope');
    const envelope={encoding:'hl-forward-disk-001',generation:generation+1,state:encoded};envelope.checksum=digest(envelope);atomic(checkpoint,envelope);
    previousRefs={...pendingRefs};generation=envelope.generation;return {generation,bytes:fs.statSync(checkpoint).size};
  }
  function load(M,sourceHashes){
    if(!fs.existsSync(checkpoint))return null;
    const e=JSON.parse(fs.readFileSync(checkpoint,'utf8')),unsigned={...e};delete unsigned.checksum;
    assert(e.encoding==='hl-forward-disk-001'&&Number.isSafeInteger(e.generation)&&e.generation>=1&&digest(unsigned)===e.checksum,'Corrupt checkpoint envelope');
    const s=e.state;assert(s&&Array.isArray(s.opportunities)&&s.comparisons,'Invalid checkpoint state');
    previousRefs={};s.opportunities=s.opportunities.map(r=>{assert(r.$opportunity,'Missing opportunity reference');return readCompressed(r.$opportunity);});
    s.comparisons=Object.fromEntries(['v4','v6'].map(m=>[m,hydrateComparison(m,s.comparisons[m],s.modelTime)]));verifyArchives(s);verifyCandles(s);M.validateState(s,sourceHashes);generation=e.generation;pendingRefs={...previousRefs};return s;
  }
  return {begin,save,load,archivePair,verifyArchives,freezeCandles,verifyCandles,readArchive:readCompressed,checkpoint,digest};
}
module.exports={atomic,digest,canonical,createStorage};
