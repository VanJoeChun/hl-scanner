'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),Module=require('node:module'),zlib=require('node:zlib');
const D=require('./daemon.cjs'),defaultScanner=path.resolve(__dirname,'../../hl_scanner/v6'),scanner=process.env.HL_COMPARE_SCANNER_DIR?path.resolve(process.env.HL_COMPARE_SCANNER_DIR):fs.existsSync(defaultScanner)?defaultScanner:path.resolve(__dirname,'../../v6-source');
const fixtureSource=fs.readFileSync(path.join(__dirname,'test_scanner.cjs'),'utf8').split("test('common scan")[0],adapter=new Module(path.join(__dirname,'__daemon_fixture.cjs'),module);adapter.filename=path.join(__dirname,'__daemon_fixture.cjs');adapter.paths=Module._nodeModulePaths(__dirname);adapter._compile(fixtureSource+'\nmodule.exports={fixture};',adapter.filename);const {fixture}=adapter.exports;
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hl-forward-daemon-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('CLI constrains cloud/data scope and validate-only cannot create a missing checkpoint',async t=>{
 assert.throws(()=>D.parse(['--data-dir','x','--data-branch','hl-v4-candle-data-001']),/Isolated/);assert.throws(()=>D.parse(['--data-dir','x','--minutes','900']),/duration/);assert.throws(()=>D.parse(['--data-dir','x','--run-id','../bad']),/run ID/);
 const a=D.parse(['--scanner-dir',scanner,'--data-dir',temp(t),'--validate-only','true']);await assert.rejects(D.run(a),/No checkpoint/);
});
test('actual bounded daemon loop records an opportunity, closes evidence and restores all checkpoint references without network',async t=>{
 const dir=temp(t),oldFetch=global.fetch,requests=[];global.fetch=async(url,options)=>{const body=JSON.parse(options.body);requests.push({url,credentials:options.credentials,body});return {status:200,ok:true,json:async()=>fixture(body,Date.now())};};t.after(()=>global.fetch=oldFetch);
 const a=D.parse(['--scanner-dir',scanner,'--data-dir',dir,'--data-branch','hl-v4-v6-forward-smoke-001','--minutes','.05','--cloud','false','--run-id','fixture-run']);const result=await D.run(a);
 assert.equal(result.restored,false);assert.ok(result.opportunities>=1);assert.ok(result.revision>=2);assert.equal(fs.existsSync(path.join(dir,'collector.lock')),false);assert.ok(requests.every(x=>x.url==='https://api.hyperliquid.xyz/info'&&x.credentials==='omit'));
 const loaded=D.load(a);assert.equal(loaded.state.opportunities.length,result.opportunities);assert.equal(loaded.state.runtime.sessions[0].mode,'smoke_not_validation');assert.equal(loaded.state.runtime.sessions[0].finishedAt>0,true);assert.ok(Object.keys(loaded.state.finalized.v4).length>0,'pending episodes are preserved as cancelled/gapped rather than retrofilled');
 const raw=zlib.gunzipSync(fs.readFileSync(path.join(dir,'run-artifacts/fixture-run/public-responses.jsonl.gz'))).toString();assert.ok(raw.includes('candleSnapshot'));assert.ok(!raw.includes('Authorization'));
 assert.deepEqual(await D.run({...a,'validate-only':true}),{validated:true,revision:result.revision});
});
test('raw sink errors are reported and close does not wait forever for an already failed file',async t=>{
 const dir=temp(t),one=D.rawWriter(dir,'same');one.sink({public:true});await one.close();const failed=D.rawWriter(dir,'same');await new Promise(resolve=>setTimeout(resolve,20));assert.throws(()=>failed.sink({public:true}),/raw_file_failed/);await assert.rejects(Promise.race([failed.close(),new Promise((_,reject)=>setTimeout(()=>reject(Error('hung')),500))]),/raw_file_failed/);
});
test('old unresolved funding without oracle evidence cannot starve fresh boundary settlements or hit a long history page limit',()=>{
 const at=Date.UTC(2026,11,9,16),old=at-30*86400000,needs=[{coin:'OLD',time:old},...Array.from({length:16},(_,i)=>({coin:'C'+i,time:at-i*3600000})),{coin:'C0',time:at}],samples=Object.fromEntries(needs.filter(n=>n.coin!=='OLD').map(n=>[n.coin+'|'+n.time,{coin:n.coin,hour:n.time,price:100,time:n.time}])),groups=D.fundingGroups(needs,samples,at);
 assert.equal(groups.length,12);assert.equal(groups[0].coin,'C0');assert.equal(groups.filter(n=>n.coin==='C0').length,1);assert.ok(groups.every(n=>n.coin!=='OLD'&&n.oracle));assert.deepEqual(D.fundingGroups([{coin:'OLD',time:old}],{},at),[]);
});
