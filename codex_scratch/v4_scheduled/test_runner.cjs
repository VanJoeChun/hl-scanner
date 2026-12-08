'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),{collect,publicClient,argumentsOf}=require('./runner.cjs'),E=require('./engine.cjs');
const scanner=fs.existsSync(path.resolve(__dirname,'../../hl_scanner/v4/core.js'))?path.resolve(__dirname,'../../hl_scanner/v4'):path.resolve(__dirname,'../../v4');
const C=require(path.join(scanner,'core.js')),S=require(path.join(scanner,'selection.js')),Cache=require(path.join(scanner,'candle_cache.js'));
test('arguments reject unknown options and limit changes outside supported scopes',()=>{assert.throws(()=>argumentsOf(['--token','x']),/Expected/);assert.throws(()=>argumentsOf(['--data-dir','x','--universe-limit','1']),/Invalid/);assert.equal(argumentsOf(['--data-dir','x'])['universe-limit'],0);});
test('public client rejects any account/order endpoint before network access',async()=>{const request=publicClient([]);await assert.rejects(request({type:'order'}),/Only public/);await assert.rejects(request({type:'clearinghouseState',user:'unused'}),/Only public/);});
test('offline no-match scan reuses real core indicators, cache and final metadata scope',async()=>{
 const now=Date.UTC(2026,11,7,12,8),calls=[],state=E.createState();
 const meta=[{universe:[{name:'BTC',szDecimals:5,maxLeverage:40}]},[{funding:'0.00001',dayNtlVlm:'10000000'}]];
 const request=async body=>{calls.push(body);if(body.type==='metaAndAssetCtxs')return meta;if(body.type==='candleSnapshot'){const ms=C.intervals[body.req.interval],end=Math.floor(now/ms)*ms;return Array.from({length:220},(_,i)=>{const at=end-(220-i)*ms;return {t:at,T:at+ms-1,o:100,h:101,l:99,c:100,v:1};});}throw Error('Unexpected quote for mixed daily state');};request.reserve=async()=>{};
 const record=await collect({C,S,Cache,state,request,now:()=>now});assert.equal(record.status,'no_match');assert.equal(record.selected,null);assert.equal(record.rows[0].stage,'daily_mixed');assert.equal(record.marketContext.btcDaily.closeVsEma50,'equal');assert.equal(calls.filter(x=>x.type==='metaAndAssetCtxs').length,2);assert.ok(Object.keys(state.cache).length);
});
