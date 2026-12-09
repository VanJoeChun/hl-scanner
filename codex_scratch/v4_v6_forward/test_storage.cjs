'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module'),zlib=require('node:zlib');
const defaultScanner=path.resolve(__dirname,'../../hl_scanner/v6'),scanner=process.env.HL_COMPARE_SCANNER_DIR?path.resolve(process.env.HL_COMPARE_SCANNER_DIR):fs.existsSync(defaultScanner)?defaultScanner:path.resolve(__dirname,'../../v6-source');
const M=require('./model.cjs'),X=require(path.join(scanner,'comparison.js')),D=require('./storage.cjs');
const helpers=fs.readFileSync(path.join(__dirname,'test_model.cjs'),'utf8').split("test('same common opportunity")[0],virtual=new Module(path.join(__dirname,'__storage_helpers.cjs'),module);virtual.filename=path.join(__dirname,'__storage_helpers.cjs');virtual.paths=Module._nodeModulePaths(__dirname);virtual._compile(helpers+'\nmodule.exports={BASE,HASHES,fresh,open,observe,stopBoth,sealed};',virtual.filename);
const {BASE,HASHES,fresh,open,observe,stopBoth,sealed}=virtual.exports;
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hl-forward-storage-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return {dir,disk:D.createStorage({dir,X})};}
test('checkpoint roundtrip replays active accounts and deduplicates identical public observations across all four arms',t=>{
 const {dir,disk}=fixture(t),s=open(fresh());disk.begin();disk.save(sealed(s));const restored=D.createStorage({dir,X}).load(M,HASHES);assert.deepEqual(restored,s);
 const files=fs.readdirSync(path.join(dir,'observations','2026-12-09'));let count=0;for(const f of files)count+=Object.keys(JSON.parse(fs.readFileSync(path.join(dir,'observations','2026-12-09',f))).records).length;assert.equal(count,2);
 const envelope=JSON.parse(fs.readFileSync(path.join(dir,'state.json')));assert.ok(envelope.state.comparisons.v4.pairs[0].baseline.$ledger);assert.ok(envelope.state.opportunities[0].$opportunity);
});
test('a crash after writing next ledger slots leaves the prior checkpoint fully restorable',t=>{
 const {dir,disk}=fixture(t),s=open(fresh());disk.begin();disk.save(sealed(s));const before=D.createStorage({dir,X}).load(M,HASHES);
 let crash=true;const broken=D.createStorage({dir,X,failpoint:()=>{if(crash)throw Error('simulated crash');}});broken.load(M,HASHES);observe(s,BASE+6000,98.79,98.81,98.8);broken.begin();assert.throws(()=>broken.save(sealed(s)),/simulated crash/);
 assert.deepEqual(D.createStorage({dir,X}).load(M,HASHES),before);crash=false;broken.begin();broken.save(sealed(s));assert.deepEqual(D.createStorage({dir,X}).load(M,HASHES),s);
});
test('immutable opportunity evidence accepts a different gzip encoding of the same content without replacing it',t=>{
 const {dir,disk}=fixture(t),s=fresh();disk.begin();disk.save(sealed(s));const env=JSON.parse(fs.readFileSync(path.join(dir,'state.json'))),ref=env.state.opportunities[0].$opportunity,file=path.join(dir,ref.path),value=JSON.parse(zlib.gunzipSync(fs.readFileSync(file))),alternative=zlib.gzipSync(JSON.stringify(value),{level:0});fs.writeFileSync(file,alternative);
 // Saving must retain the existing valid encoding and update its reference digest.
 disk.begin();disk.save(sealed(s));assert.deepEqual(fs.readFileSync(file),alternative);assert.deepEqual(D.createStorage({dir,X}).load(M,HASHES),s);
});
test('tampered shared quotes and compressed ledger bytes fail closed on restore',t=>{
 const {dir,disk}=fixture(t),s=open(fresh());disk.begin();disk.save(sealed(s));const folder=path.join(dir,'observations','2026-12-09'),file=path.join(folder,fs.readdirSync(folder)[0]),data=JSON.parse(fs.readFileSync(file));data.records[Object.keys(data.records)[0]].markPx=999;fs.writeFileSync(file,JSON.stringify(data));assert.throws(()=>D.createStorage({dir,X}).load(M,HASHES),/observation/);
 const second=fixture(t),v=fresh();second.disk.begin();second.disk.save(sealed(v));const e=JSON.parse(fs.readFileSync(path.join(second.dir,'state.json'))),ref=e.state.comparisons.v4.pairs[0].baseline.$ledger;fs.appendFileSync(path.join(second.dir,ref.path),'bad');assert.throws(()=>D.createStorage({dir:second.dir,X}).load(M,HASHES),/checksum/);
});
test('closed pair archives retain replay evidence and compacted results after restart',t=>{
 const {dir,disk}=fixture(t),s=open(fresh()),end=stopBoth(s),before=M.results(s,end);disk.begin();assert.equal(M.compact(s,p=>disk.archivePair(p),end),2);disk.save(sealed(s));const restored=D.createStorage({dir,X}).load(M,HASHES),after=M.results(restored,end);
 assert.equal(restored.comparisons.v4.pairs.length,0);assert.equal(after[0].v4.primary.netR,before[0].v4.primary.netR);assert.equal(after[0].v6.secondary.netR,before[0].v6.secondary.netR);assert.ok(after[0].v4.archive.path.startsWith('archives/'));
 const ref=restored.finalized.v4[after[0].v4.pairId].archive;fs.appendFileSync(path.join(dir,ref.path),'bad');assert.throws(()=>D.createStorage({dir,X}).load(M,HASHES),/checksum/);
});
test('canonical candle snapshots are deduplicated across cache timestamps and tampering fails restore',t=>{
 const {dir,disk}=fixture(t),s=fresh(),frame={schema:1,coin:'ALT',interval:'15m',rows:[{t:BASE-900000,T:BASE-1,o:100,h:101,l:99,c:100,v:1}],savedAt:BASE,fullFetchedAt:BASE};
 const a=disk.freezeCandles({'ALT|15m':frame}),b=disk.freezeCandles({'ALT|15m':{...frame,savedAt:BASE+1000}});assert.equal(a['ALT|15m'].path,b['ALT|15m'].path);assert.equal(a['ALT|15m'].sha256,b['ALT|15m'].sha256);
 // Add evidence before registration so the immutable scan hash includes references.
 const v=M.createState(HASHES,BASE),scan=s.opportunities[0].scan;scan.candleCacheEvidenceRefs=a;M.register(v,scan,BASE+20);disk.begin();disk.save(sealed(v));assert.equal(D.createStorage({dir,X}).load(M,HASHES).opportunities.length,1);
 fs.appendFileSync(path.join(dir,a['ALT|15m'].path),'bad');assert.throws(()=>D.createStorage({dir,X}).load(M,HASHES),/checksum/);
});
