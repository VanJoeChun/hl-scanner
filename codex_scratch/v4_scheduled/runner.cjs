'use strict';
// Public information endpoints only. No exchange account, wallet, key, signature or order API.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const E=require('./engine.cjs'),API='https://api.hyperliquid.xyz/info',sleep=ms=>new Promise(r=>setTimeout(r,ms));
const clone=x=>JSON.parse(JSON.stringify(x));
function argumentsOf(argv){const a={};for(let i=0;i<argv.length;i+=2){if(!['--data-dir','--scanner-dir','--run-id','--universe-limit'].includes(argv[i])||!argv[i+1])throw Error('Expected --data-dir PATH --scanner-dir PATH [--run-id ID] [--universe-limit 0|20|50]');a[argv[i].slice(2)]=argv[i+1];}if(!a['data-dir'])throw Error('--data-dir is required');a['universe-limit']=Number(a['universe-limit']||0);if(![0,20,50].includes(a['universe-limit']))throw Error('Invalid universe limit');return a;}
function requestWeight(body){
  if(body.type==='l2Book')return 2;
  if(body.type!=='candleSnapshot')return 20;
  const ms={'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000}[body.req?.interval],start=body.req?.startTime,end=body.req?.endTime;
  if(!ms||!Number.isFinite(start)||!Number.isFinite(end)||end<start)throw Error('Invalid candle interval or request range');
  const expected=Math.min(5000,Math.ceil((end-start)/ms)+2);
  return 20+Math.max(1,Math.ceil(expected/60));
}
async function collect({C,S,Cache,state,request,universeLimit=0,now=Date.now}){
  const config={...C.DEFAULTS,capital:200,riskPct:.5,minVolume:1e6,universeLimit,stopAtr:.75,holdHours:8};
  const cache=Cache.create({now,store:{get:async key=>state.cache[key],set:async(key,v)=>{state.cache[key]=v;}},fetchRows:(coin,interval,startTime,endTime)=>request({type:'candleSnapshot',req:{coin,interval,startTime,endTime}})});
  const candles=(coin,iv,asOf)=>cache.get(coin,iv,asOf);
  const scope=raw=>{
    if(!Array.isArray(raw)||!Array.isArray(raw[0]?.universe)||!Array.isArray(raw[1]))throw Error('Invalid public market metadata');
    const listed=raw[0].universe.map((u,i)=>({...u,funding:+raw[1][i]?.funding,volume24h:+raw[1][i]?.dayNtlVlm})).filter(u=>!u.isDelisted);
    let universe=listed.filter(u=>Number.isFinite(u.volume24h)&&u.volume24h>=config.minVolume).sort((a,b)=>b.volume24h-a.volume24h||a.name.localeCompare(b.name));
    const eligibleCount=universe.length;if(universeLimit)universe=universe.slice(0,universeLimit);
    return {listedCount:listed.length,eligibleCount,scopeCount:universe.length,universe,identity:JSON.stringify(universe.map(u=>u.name).sort())};
  };
  const record={id:'scheduled|'+now()+'|'+crypto.randomUUID(),version:'hl-v4-scheduled-001',policy:S.POLICY,startedAt:now(),settings:config,selected:null,errors:[],screeningPasses:[]};
  let raw=await request({type:'metaAndAssetCtxs'});
  for(let attempt=0;attempt<3;attempt++){
    const asOf=now(),initial=scope(raw),pass={asOf,...initial,universe:undefined,rows:[],errors:[],candidates:[],excluded:[]};record.screeningPasses.push(pass);
    const btc=await candles('BTC','1d',asOf),bc=btc.map(k=>k.c),btc50=C.emaLast(bc,50),btc20=C.emaLast(bc,20),btc14=bc.at(-1)/bc.at(-15)-1;
    const marketContext={asOf,btcDaily:{closedAt:btc.at(-1).T,close:bc.at(-1),ema20:btc20,ema50:btc50,return14d:btc14,closeVsEma50:bc.at(-1)>btc50?'up':bc.at(-1)<btc50?'down':'equal',regime:bc.at(-1)>btc50&&btc20>btc50?'up':bc.at(-1)<btc50&&btc20<btc50?'down':'mixed'}};
    const queue=initial.universe.slice(),screened=[];
    const worker=async()=>{while(queue.length){const u=queue.shift();try{
      const frames={'1d':u.name==='BTC'?btc:await candles(u.name,'1d',asOf)},dc=frames['1d'].map(k=>k.c),d20=C.emaLast(dc,20),d50=C.emaLast(dc,50),side=dc.at(-1)>d50&&d20>d50?'L':dc.at(-1)<d50&&d20<d50?'S':null;
      let stage=!side?'daily_mixed':side==='L'&&dc.at(-1)/dc.at(-15)-1-btc14<=0?'relative_strength':null;
      if(!stage){frames['1h']=await candles(u.name,'1h',asOf);const oc=frames['1h'].map(k=>k.c),o20=C.emaLast(oc,20),o50=C.emaLast(oc,50);if(side==='L'?!(o20>o50&&oc.at(-1)>o50):!(o20<o50&&oc.at(-1)<o50))stage='hourly_mixed';}
      if(!stage){frames['15m']=await candles(u.name,'15m',asOf);const qc=frames['15m'].map(k=>k.c),q20=C.emaLast(qc,20),q50=C.emaLast(qc,50);if(side==='L'?q20<=q50:q20>=q50)stage='quarter_mixed';}
      if(!stage){frames['4h']=await candles(u.name,'4h',asOf);const signal=C.evaluate({...u,funding:Number.isFinite(u.funding)?u.funding:0},frames,btc,asOf);pass.rows.push({coin:u.name,stage:'evaluated',signal,volume24h:u.volume24h});if(signal&&signal.criteria.filter(k=>k.name!=='현재 펀딩').every(k=>k.pass))screened.push({signal,volume24h:u.volume24h});}
      else pass.rows.push({coin:u.name,stage,side});
    }catch(err){pass.errors.push({coin:u.name,error:err.message});pass.rows.push({coin:u.name,stage:'data_error'});}}};
    await Promise.all([worker(),worker()]);
    await request.reserve(20+screened.length*2);raw=await request({type:'metaAndAssetCtxs'},{reserved:true,attempts:1});const fundingAt=now(),final=scope(raw);
    if(!C.sameCompletedWindow(asOf,now())||initial.identity!==final.identity){pass.status='rescreen';continue;}
    Object.assign(record,{asOf,marketContext,listedCount:final.listedCount,eligibleCount:final.eligibleCount,scopeCount:final.scopeCount,errors:pass.errors,rows:pass.rows});
    const candidates=await Promise.all(screened.map(async c=>{try{
      const i=raw[0].universe.findIndex(u=>u.name===c.signal.coin),asset=raw[0].universe[i],ctx=raw[1][i];if(i<0||asset.isDelisted)throw Error('Listing changed');
      const signal=clone(c.signal);signal.funding=+ctx.funding;signal.fundingObservedAt=fundingAt;signal.szDecimals=+asset.szDecimals;signal.maxLeverage=+asset.maxLeverage;
      const gate=signal.criteria.find(k=>k.name==='현재 펀딩');gate.value=signal.funding;gate.pass=signal.side==='L'?signal.funding<1e-4:signal.funding>-2e-5;signal.score=signal.criteria.filter(k=>k.pass).length;
      const b=await request({type:'l2Book',coin:signal.coin},{reserved:true,attempts:1,timeoutMs:1800}),receivedAt=now(),book=C.normalizeBook(b,receivedAt),plan=C.buildPlan(signal,book,config,receivedAt),candidate={signal,plan,volume24h:+ctx.dayNtlVlm};
      if(plan.valid&&[book.bids,book.asks].some(levels=>levels.reduce((sum,x)=>sum+x.sz,0)<plan.qty))candidate.error='Insufficient observed L2 depth';
      return candidate;
    }catch(err){pass.errors.push({coin:c.signal.coin,error:err.message});return {...c,error:err.message};}}));
    pass.candidates=candidates;if(!C.sameCompletedWindow(asOf,now())){pass.status='rescreen_after_quotes';raw=await request({type:'metaAndAssetCtxs'});continue;}
    const ranked=S.rankCandidates(candidates,now());pass.excluded=ranked.excluded.map(x=>({coin:x.candidate.signal?.coin,reasons:x.reasons}));
    record.candidates=candidates;record.excluded=pass.excluded;record.validCount=ranked.ranked.length;
    if(ranked.selected&&S.inspect(ranked.selected,now()).reasons.length){record.status='refresh_required';break;}
    record.selected=ranked.selected;record.status=ranked.selected?(pass.errors.length?'partial_selected':'selected'):(pass.errors.length?'partial_no_match':'no_match');pass.status=record.status;break;
  }
  record.status||='refresh_required';record.finishedAt=now();record.cache={...cache.stats};return record;
}
function publicClient(rawLog){
  const budget=[];let serial=Promise.resolve();
  async function reserve(weight){if(weight>650)throw Error('API final batch exceeds conservative budget');const job=serial.then(async()=>{for(;;){const t=Date.now();while(budget.length&&t-budget[0].at>=60050)budget.shift();if(budget.reduce((s,x)=>s+x.weight,0)+weight<=650){budget.push({at:t,weight});return;}await sleep(500);}});serial=job.catch(()=>{});return job;}
  const request=async(body,{reserved=false,attempts=3,timeoutMs=9000}={})=>{
    if(!['metaAndAssetCtxs','candleSnapshot','l2Book','fundingHistory'].includes(body.type))throw Error('Only public observation requests are allowed');
    for(let attempt=0;attempt<attempts;attempt++){
      const weight=requestWeight(body);
      if(!reserved||attempt)await reserve(weight);const sentAt=Date.now(),entry={request:clone(body),sentAt};rawLog.push(entry);
      try{const res=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(timeoutMs)});entry.receivedAt=Date.now();entry.httpStatus=res.status;if(!res.ok)throw Error('Public API HTTP '+res.status);entry.response=await res.json();return clone(entry.response);}
      catch(err){entry.error=err.message;if(attempt===attempts-1)throw err;await sleep((attempt+1)*1000);}
    }
  };request.reserve=reserve;return request;
}
async function main(argv){
  const a=argumentsOf(argv),dir=path.resolve(a['data-dir']),scanner=path.resolve(a['scanner-dir']||'hl_scanner/v4');fs.mkdirSync(dir,{recursive:true});
  const runId=a['run-id']||new Date().toISOString().replace(/[:.]/g,'-');if(!/^[A-Za-z0-9._-]{1,120}$/.test(runId))throw Error('Unsafe run ID');
  const lock=path.join(dir,'collector.lock');const fd=fs.openSync(lock,'wx');
  try{
    const C=require(path.join(scanner,'core.js')),S=require(path.join(scanner,'selection.js')),Cache=require(path.join(scanner,'candle_cache.js'));
    const checkpoint=path.join(dir,'state.json'),state=fs.existsSync(checkpoint)?JSON.parse(fs.readFileSync(checkpoint,'utf8')):E.createState();
    E.validateState(state);
    const sources={};for(const file of [path.join(scanner,'core.js'),path.join(scanner,'selection.js'),path.join(scanner,'candle_cache.js'),__filename,path.join(__dirname,'engine.cjs')])sources[path.basename(file)]=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if(state.sourceSha256&&JSON.stringify(state.sourceSha256)!==JSON.stringify(sources))throw Error('Strategy/collector source changed: use a NEW data branch/protocol; old checkpoint preserved');state.sourceSha256=sources;
    const fixedConfig={universeLimit:a['universe-limit'],minVolume:1e6};if(state.fixedConfig&&JSON.stringify(state.fixedConfig)!==JSON.stringify(fixedConfig))throw Error('Scan scope changed: use a NEW data branch');state.fixedConfig=fixedConfig;
    const startedAt=Date.now(),run={schema:1,id:runId,protocol:E.PROTOCOL,startedAt,previousRunAt:state.lastRunAt,observedRunGapMs:state.lastRunAt?startedAt-state.lastRunAt:null,sourceSha256:sources,raw:[],errors:[]},request=publicClient(run.raw);
    // Resume outcomes only for recommendations already recorded before these candles existed.
    const coins=[...new Set(state.episodes.filter(e=>Object.values(e.arms).some(a=>['pending','open','partial'].includes(a.status)||a.fundingDues.some(d=>d.rate===null))).map(e=>e.coin))];
    for(const coin of coins){try{
      const episodes=state.episodes.filter(e=>e.coin===coin),arms=episodes.flatMap(e=>Object.values(e.arms)),active=arms.filter(a=>['pending','open','partial'].includes(a.status)),missingProxy=arms.flatMap(a=>a.fundingDues).filter(d=>d.rate===null&&d.oracleProxy===null),asOf=Date.now(),needed=[...active.map(a=>a.lastBar+E.BAR),...missingProxy.map(d=>d.time)],startTime=needed.length?Math.min(...needed):asOf-E.BAR;
      let rows=[];if(needed.length&&startTime<=Math.floor(asOf/E.BAR)*E.BAR-E.BAR){if(asOf-startTime>4990*E.BAR)throw Error('Candle history exceeded API retention: no path invented');const raw=await request({type:'candleSnapshot',req:{coin,interval:'15m',startTime,endTime:asOf}});rows=C.closedCandles(raw,'15m',asOf,1);}
      const dues=episodes.flatMap(e=>Object.values(e.arms)).flatMap(a=>a.fundingDues).filter(d=>d.rate===null),fundStart=Math.min(startTime,...dues.map(d=>d.time));
      const rates=await request({type:'fundingHistory',coin,startTime:fundStart-5000,endTime:asOf});if(!Array.isArray(rates))throw Error('Invalid funding history');
      for(const e of episodes)E.advance(e,rows,asOf,rates);
    }catch(err){run.errors.push({stage:'resume',coin,error:err.message});}}
    try{run.scan=await collect({C,S,Cache,state,request,universeLimit:a['universe-limit']});E.register(state,run.scan,C);}catch(err){run.errors.push({stage:'scan',error:err.message});run.scan={id:'scheduled|'+runId,startedAt,finishedAt:Date.now(),status:'failed',selected:null,errors:[{error:err.message}]};}
    state.lastRunAt=Date.now();state.revision++;run.finishedAt=state.lastRunAt;run.results=E.results(state);run.checkpointRevision=state.revision;
    const runs=path.join(dir,'runs',new Date(startedAt).toISOString().slice(0,10));fs.mkdirSync(runs,{recursive:true});const archive=path.join(runs,runId+'.json.gz');fs.writeFileSync(archive,zlib.gzipSync(JSON.stringify(run)),{flag:'wx'});
    const atomic=(target,value)=>{const tmp=target+'.tmp-'+process.pid;fs.writeFileSync(tmp,JSON.stringify(value));fs.renameSync(tmp,target);};
    E.validateState(state);const latest={schema:1,mode:E.PROTOCOL.mode,runId,updatedAt:state.lastRunAt,protocol:E.PROTOCOL,scan:run.scan,errors:run.errors,results:run.results};
    atomic(checkpoint,state);atomic(path.join(dir,'latest.json'),latest);fs.writeFileSync(path.join(dir,'backup.json.gz'),zlib.gzipSync(JSON.stringify({state,latest})));
    console.log(JSON.stringify({runId,status:run.scan.status,selected:run.scan.selected?.plan?.coin||null,episodes:state.episodes.length,errors:run.errors,archive}));
    if(run.scan.status==='failed'||run.errors.length)process.exitCode=1;
  }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
if(require.main===module)main(process.argv.slice(2)).catch(err=>{console.error(err.message);process.exitCode=1;});
module.exports={collect,publicClient,argumentsOf,requestWeight};
