'use strict';
// Common prospective opportunity. Preserved six gates plus the exact v6 market
// timing module; browser-local manual-stop history is explicitly unavailable.
const crypto=require('node:crypto');
const MINUTE=60000,clone=x=>JSON.parse(JSON.stringify(x)),stamp=x=>Number.isSafeInteger(x)&&x>=0;
const numeric=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x))?Number(x):null;
const CLEAR_SERVER_RISK=Object.freeze({available:true,blockedSides:[],until:{L:null,S:null},events:[],reasons:[]});
const SERVER_RISK_MODE='market_timing_only_without_browser_manual_stop_guard';
const BASE_INTERVALS=new Set(['1d','4h','1h','15m']),REQUIRED_INDICATOR_BARS=150;
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function knownVeto(c){
  const t=c?.timing,e=t?.evidence,d=c?.plan?.side==='L'?1:-1;
  return e?.confirmation?.status==='known'&&!e.confirmation.pass||
    e?.btc?.status==='known'&&!(d*e.btc.r5>0&&d*e.btc.r30>0)||
    e?.coin?.status==='known'&&!(d*e.coin.r5>0&&d*e.coin.r30>0)||
    e?.risk?.status==='known'&&e.risk.blocked===true;
}
function sourceProblems(candidate,at,C,S){
  const p=candidate?.plan,s=p?.signal;if(!p||!s)return [];
  const reasons=[],book=p.book;
  if(!book||book.coin!==p.coin||s.coin!==p.coin)reasons.push('final_quote_identity_mismatch');
  if(!stamp(book?.time)||!stamp(book?.receivedAt)||!C.freshBook(book,at,S.POLICY.maxBookAgeMs))reasons.push('final_quote_stale_or_clock_mismatch');
  if(!stamp(s.fundingObservedAt)||s.fundingObservedAt>at+1000||at-s.fundingObservedAt>S.POLICY.maxFundingAgeMs)reasons.push('final_funding_stale_or_clock_mismatch');
  if(!s.closedTimes||!C.signalIsCurrent(s,at))reasons.push('final_base_window_stale');
  if(!stamp(p.expiresAt)||at>=p.expiresAt)reasons.push('final_shared_entry_expired');
  return reasons;
}
function marketScope(raw,universeLimit){
  if(!Array.isArray(raw)||!Array.isArray(raw[0]?.universe)||!Array.isArray(raw[1]))throw Error('invalid_public_market_metadata');
  if(raw[1].length!==raw[0].universe.length)throw Error('market_context_length_mismatch');
  const names=new Set(),listed=[];
  for(let i=0;i<raw[0].universe.length;i++){
    const u=raw[0].universe[i];if(!u||typeof u.name!=='string'||!u.name||names.has(u.name))throw Error('invalid_or_duplicate_market_symbol');names.add(u.name);
    if(!u.isDelisted){const volume24h=numeric(raw[1][i]?.dayNtlVlm);if(volume24h===null||volume24h<0)throw Error('listed_market_volume_unavailable');listed.push({...u,funding:numeric(raw[1][i]?.funding),volume24h});}
  }
  let universe=listed.filter(u=>Number.isFinite(u.volume24h)&&u.volume24h>=1e6).sort((a,b)=>b.volume24h-a.volume24h||(a.name<b.name?-1:a.name>b.name?1:0));
  const eligibleCount=universe.length;if(universeLimit)universe=universe.slice(0,universeLimit);
  return {listedCount:listed.length,eligibleCount,scopeCount:universe.length,volumeExcludedCount:listed.length-eligibleCount,limitedCount:eligibleCount-universe.length,universe,identity:JSON.stringify(universe.map(u=>u.name).sort())};
}
async function collect({C,S,T,Cache,state,request,now=Date.now,universeLimit=0,shouldStop=()=>false}={}){
  if(!C||!S||!T||!Cache||!state||typeof request!=='function'||typeof request.reserve!=='function'||![0,20,50].includes(universeLimit))throw Error('invalid_common_scanner_dependencies');
  state.cache||={};
  const config={...C.DEFAULTS,capital:200,riskPct:.5,maxLeverage:1,minVolume:1e6,universeLimit,stopAtr:.75,holdHours:8};
  let lastClock=null;
  function clock(){const at=now();if(!stamp(at)||stamp(lastClock)&&at<lastClock)throw Error('common_scanner_clock_regressed');lastClock=at;return at;}
  function check(){if(shouldStop())throw Error('common_scanner_stopped');clock();}
  const startedAt=clock(),record={id:'common|'+startedAt+'|'+crypto.randomUUID(),version:'hl-v4-v6-common-scan-001',startedAt,asOf:startedAt,decisionAt:startedAt,finishedAt:startedAt,status:'running',baselineStatus:'unavailable',candidateStatus:'unavailable',baselineSelected:null,candidateSelected:null,selected:null,candidates:[],excluded:[],errors:[],screeningPasses:[],settings:config,serverManualRisk:SERVER_RISK_MODE,serverRiskSnapshot:clone(CLEAR_SERVER_RISK),primaryEligible:false,evidenceRequests:[]};
  async function req(body,options){
    check();const x=await request(body,{priority:'scan',...options,shouldStop});check();
    if(!x||!Object.hasOwn(x,'data')||!stamp(x.receivedAt)||x.receivedAt>clock()+1000)throw Error('missing_public_receipt_provenance');
    record.evidenceRequests.push({sequence:x.sequence??null,type:body.type,coin:body.coin??body.req?.coin??null,interval:body.req?.interval??null,sentAt:x.sentAt??null,receivedAt:x.receivedAt});return x;
  }
  const candleReceipts=new Map();
  const cache=Cache.create({now:clock,store:{get:async key=>state.cache[key],set:async(key,value)=>{state.cache[key]=value;}},fetchRows:async(coin,interval,startTime,endTime,context)=>{
    const body={type:'candleSnapshot',req:{coin,interval,startTime,endTime}},x=await req(body,{reserved:context?.reserved===true});
    candleReceipts.set(coin+'|'+interval,{request:clone(body),rawResponse:clone(x.data),sentAt:x.sentAt??null,receivedAt:x.receivedAt,sequence:x.sequence??null});return x.data;
  }});
  const candles=async(coin,iv,asOf,context)=>{
    check();const key=coin+'|'+iv,before=candleReceipts.get(key);
    try{const rows=await cache.get(coin,iv,asOf,context);check();return rows;}
    catch(e){
      check();const receipt=candleReceipts.get(key),ms=C.intervals[iv],expectedEnd=Math.floor(asOf/ms)*ms;
      // Only a NEW successful full-lookback response can establish known
      // indicator warmup. A delta, stale receipt, gap, HTTP failure or malformed
      // candle remains an unknown data error. This never infers a listing date.
      if(BASE_INTERVALS.has(iv)&&/완료봉 부족.*\/150\)/.test(e.message||'')&&receipt&&receipt!==before&&receipt.request.req.endTime===asOf&&receipt.request.req.startTime<=expectedEnd-REQUIRED_INDICATOR_BARS*ms){
        let rows;try{rows=C.closedCandles(receipt.rawResponse,iv,asOf,1);}catch(_){}
        if(rows&&rows.length>=1&&rows.length<REQUIRED_INDICATOR_BARS){
          const warming=Error('indicator_warmup');warming.warmupEvidence={kind:'indicator_warmup',basis:'fresh_contiguous_completed_history_from_full_lookback_response_no_listing_date_inference',coin,interval:iv,asOf,availableBars:rows.length,requiredBars:REQUIRED_INDICATOR_BARS,rows:clone(rows),...clone(receipt)};throw warming;
        }
      }
      throw e;
    }
  };
  function finish(status,baselineStatus='unavailable',candidateStatus='unavailable'){
    const at=clock();record.status=status;record.baselineStatus=baselineStatus;record.candidateStatus=candidateStatus;record.decisionAt=record.decisionFrozen?record.decisionAt:Math.max(record.asOf,at);record.finishedAt=at;
    record.primaryEligible=record.errors.length===0&&baselineStatus!=='unavailable'&&candidateStatus!=='unavailable';record.cache={...cache.stats};return record;
  }
  function bindPass(pass){
    record.asOf=pass.asOf;record.rows=pass.rows;record.errors=pass.errors;record.candidates=pass.candidates;record.excluded=pass.excluded;record.marketContext=pass.marketContext;record.warmupExclusions=pass.warmupExclusions;
    for(const k of ['listedCount','eligibleCount','scopeCount','volumeExcludedCount','limitedCount'])record[k]=pass[k];
  }
  try{
    let snapshot=(await req({type:'metaAndAssetCtxs'})).data;
    passes: for(let passNumber=1;passNumber<=3;passNumber++){
      check();const asOf=clock(),scope=marketScope(snapshot,universeLimit),pass={number:passNumber,asOf,...scope,universe:undefined,rows:[],errors:[],candidates:[],excluded:[],warmupExclusions:[],sourceFrames:{},status:'screening'};
      record.screeningPasses.push(pass);bindPass(pass);
      if(!scope.universe.length){pass.status='no_eligible';return finish('no_eligible','wait','wait');}
      const btc=await candles('BTC','1d',asOf),bc=btc.map(x=>x.c),btc14=bc.at(-1)/bc.at(-15)-1,ema20=C.emaLast(bc,20),ema50=C.emaLast(bc,50),close=bc.at(-1);
      pass.marketContext={asOf,btcDaily:{closedAt:btc.at(-1).T,close,ema20,ema50,return14d:btc14,closeVsEma50:close>ema50?'up':close<ema50?'down':'equal',regime:close>ema50&&ema20>ema50?'up':close<ema50&&ema20<ema50?'down':'mixed'}};
      bindPass(pass);const queue=scope.universe.slice(),screened=[],frameMap=new Map();
      async function worker(){while(queue.length){
        check();const u=queue.shift();try{
          const frames={'1d':u.name==='BTC'?btc:await candles(u.name,'1d',asOf)},dc=frames['1d'].map(x=>x.c),d20=C.emaLast(dc,20),d50=C.emaLast(dc,50),side=dc.at(-1)>d50&&d20>d50?'L':dc.at(-1)<d50&&d20<d50?'S':null;
          let stage=!side?'daily_mixed':side==='L'&&dc.at(-1)/dc.at(-15)-1-btc14<=0?'relative_strength':null;
          if(!stage){frames['1h']=await candles(u.name,'1h',asOf);const oc=frames['1h'].map(x=>x.c),o20=C.emaLast(oc,20),o50=C.emaLast(oc,50);if(side==='L'?!(o20>o50&&oc.at(-1)>o50):!(o20<o50&&oc.at(-1)<o50))stage='hourly_mixed';}
          if(!stage){frames['15m']=await candles(u.name,'15m',asOf);const qc=frames['15m'].map(x=>x.c),q20=C.emaLast(qc,20),q50=C.emaLast(qc,50);if(side==='L'?q20<=q50:q20>=q50)stage='quarter_mixed';}
          if(!stage){
            frames['4h']=await candles(u.name,'4h',asOf);const signal=C.evaluate({...u,funding:Number.isFinite(u.funding)?u.funding:0},frames,btc,asOf);
            pass.rows.push({coin:u.name,stage:'evaluated',signal,volume24h:u.volume24h});
            pass.sourceFrames[u.name]=Object.fromEntries(Object.entries(frames).map(([iv,rows])=>[iv,{count:rows.length,closedAt:rows.at(-1).T,sha256:digest(rows)}]));
            if(signal&&signal.criteria.filter(x=>x.name!=='현재 펀딩').every(x=>x.pass)){screened.push({signal,volume24h:u.volume24h});frameMap.set(u.name,frames);}
          }else pass.rows.push({coin:u.name,stage,side});
        }catch(e){check();if(e.warmupEvidence){const evidence=clone(e.warmupEvidence);pass.warmupExclusions.push(evidence);pass.rows.push({coin:u.name,stage:'indicator_warmup',interval:evidence.interval,availableBars:evidence.availableBars,requiredBars:evidence.requiredBars,evidenceSha256:digest(evidence)});}else{pass.errors.push({coin:u.name,stage:'base',error:e.message});pass.rows.push({coin:u.name,stage:'data_error'});}}
      }}
      await Promise.all([worker(),worker()]);check();
      for(let round=1;round<=3;round++){
        const confirmed=screened.filter(c=>T.confirmation(frameMap.get(c.signal.coin)['15m'],c.signal.side,clock()).pass),minuteCoins=[...new Set(['BTC',...confirmed.map(c=>c.signal.coin)])];
        await request.reserve(24*minuteCoins.length+20+2*screened.length,'scan',shouldStop);check();
        const timingAt=clock(),minuteRows=new Map();
        await Promise.all(minuteCoins.map(async coin=>{try{minuteRows.set(coin,await candles(coin,'1m',timingAt,{reserved:true}));}catch(e){check();minuteRows.set(coin,[]);pass.errors.push({coin,stage:'intraday',round,error:e.message});}}));
        pass.marketContext.intraday={asOf:timingAt,btc:T.momentum(minuteRows.get('BTC')||[],timingAt)};
        const fresh=await req({type:'metaAndAssetCtxs'},{reserved:true,attempts:1}),fundingAt=fresh.receivedAt,freshScope=marketScope(fresh.data,universeLimit),validationAt=clock();
        pass.validationObservedAt=fundingAt;pass.validationSymbols=freshScope.universe.map(u=>u.name);
        if(!C.sameCompletedWindow(asOf,validationAt)||scope.identity!==freshScope.identity){
          pass.status='rescreen';pass.restartReason=!C.sameCompletedWindow(asOf,validationAt)?'completed_window_changed':'eligible_membership_changed';snapshot=fresh.data;continue passes;
        }
        for(const key of ['listedCount','eligibleCount','scopeCount','volumeExcludedCount','limitedCount'])pass[key]=freshScope[key];bindPass(pass);
        if(!screened.length){pass.status=pass.errors.length?'partial_no_match':'no_match';return finish(pass.status,pass.errors.length?'unavailable':'wait',pass.errors.length?'unavailable':'wait');}
        if(Math.floor(timingAt/MINUTE)!==Math.floor(validationAt/MINUTE)){pass.minuteRefreshes=(pass.minuteRefreshes||0)+1;continue;}
        const [meta,ctx]=fresh.data;
        const candidates=await Promise.all(screened.map(async c=>{try{
          const i=meta.universe.findIndex(u=>u.name===c.signal.coin),asset=meta.universe[i],context=ctx[i];
          if(i<0||asset.isDelisted||!context)throw Error('final_market_unavailable');const volume24h=+context.dayNtlVlm;
          if(!Number.isFinite(volume24h)||volume24h<1e6)throw Error('final_volume_unavailable');
          const funding=numeric(context.funding);if(funding===null)throw Error('final_funding_unavailable');
          const precision=numeric(asset.szDecimals),maxLeverage=numeric(asset.maxLeverage);if(!Number.isInteger(precision)||precision<0||precision>6||maxLeverage===null||maxLeverage<=0)throw Error('final_market_spec_unavailable');
          const signal=clone(c.signal);signal.baseAsOf=signal.asOf;signal.asOf=timingAt;signal.timingExpiresAt=(Math.floor(timingAt/MINUTE)+1)*MINUTE;signal.funding=funding;signal.fundingObservedAt=fundingAt;signal.szDecimals=precision;signal.maxLeverage=maxLeverage;
          const gate=signal.criteria.find(x=>x.name==='현재 펀딩');gate.value=signal.funding;gate.pass=signal.side==='L'?signal.funding<1e-4:signal.funding>-2e-5;signal.score=signal.criteria.filter(x=>x.pass).length;
          const quote=await req({type:'l2Book',coin:signal.coin},{reserved:true,attempts:1,timeoutMs:1800}),at=clock(),book=C.normalizeBook(quote.data,quote.receivedAt);
          if(book.coin!==signal.coin)throw Error('final_quote_identity_mismatch');
          if(!stamp(book.time)||!stamp(book.receivedAt)||!C.freshBook(book,at,S.POLICY.maxBookAgeMs))throw Error('final_quote_stale_or_clock_mismatch');
          const plan=C.buildPlan(signal,book,config,at),sourceIssues=sourceProblems({plan},clock(),C,S);if(sourceIssues.length)throw Error(sourceIssues.join('; '));
          const timing=T.assess({coin:signal.coin,side:signal.side,coinRows:minuteRows.get(signal.coin)||[],btcRows:minuteRows.get('BTC')||[],quarterRows:frameMap.get(signal.coin)['15m'],asOf:timingAt,now:at,risk:CLEAR_SERVER_RISK});
          const candidate={signal,plan,volume24h,timing};if(plan.valid&&[book.bids,book.asks].some(levels=>levels.reduce((sum,x)=>sum+x.sz,0)<plan.qty)){candidate.error='Insufficient observed L2 depth';candidate.knownRejection=true;}return candidate;
        }catch(e){check();pass.errors.push({coin:c.signal.coin,stage:'quote',error:e.message});return {...c,error:e.message};}}));
        pass.candidates=candidates;bindPass(pass);const decisionAt=clock();
        if(!C.sameCompletedWindow(asOf,decisionAt)){pass.status='rescreen_after_quotes';snapshot=(await req({type:'metaAndAssetCtxs'})).data;continue passes;}
        if(Math.floor(timingAt/MINUTE)!==Math.floor(decisionAt/MINUTE)){pass.minuteRefreshes=(pass.minuteRefreshes||0)+1;continue;}
        const verifyFinalSources=(at,stage)=>{
          const issues=candidates.flatMap(c=>sourceProblems(c,at,C,S).map(error=>({coin:c.plan.coin,error})));
          if(!issues.length)return true;
          (pass.sourceRefreshes||=[]).push({at,round,stage,issues});
          if(round===3)for(const x of issues)pass.errors.push({...x,stage:'final_source'});
          return false;
        };
        if(!verifyFinalSources(decisionAt,'before_ranking'))continue;
        const baseline=S.rankCandidates(candidates,decisionAt),candidate=T.rank(candidates,decisionAt,{risk:CLEAR_SERVER_RISK}),finalAt=clock();
        if(!C.sameCompletedWindow(asOf,finalAt)){pass.status='rescreen_before_decision';snapshot=(await req({type:'metaAndAssetCtxs'})).data;continue passes;}
        if(Math.floor(timingAt/MINUTE)!==Math.floor(finalAt/MINUTE))continue;
        if(!verifyFinalSources(finalAt,'after_ranking'))continue;
        if([baseline.selected,candidate.selected].filter(Boolean).some(c=>S.inspect(c,finalAt).reasons.length)){pass.quoteRefreshes=(pass.quoteRefreshes||0)+1;continue;}
        record.baselineSelected=baseline.selected;record.candidateSelected=candidate.selected;record.selected=candidate.selected;record.timingAsOf=timingAt;record.decisionAt=finalAt;record.decisionFrozen=true;record.timingPolicy=T.POLICY;record.baselinePolicy=S.POLICY;record.baselineRankedCount=baseline.ranked.length;record.candidateRankedCount=candidate.ranked.length;
        pass.excluded=candidate.excluded.map(x=>({coin:x.candidate?.plan?.coin??x.candidate?.signal?.coin??null,reasons:x.reasons}));record.excluded=pass.excluded;
        const baselineStatus=baseline.selected?'selected':pass.errors.length?'unavailable':'wait';
        const candidateStatus=candidate.selected?'selected':baseline.ranked.length?baseline.ranked.every(knownVeto)?'wait':'unavailable':pass.errors.length?'unavailable':'wait';
        pass.status=pass.errors.length?'partial_observed':'observed';return finish(pass.status,baselineStatus,candidateStatus);
      }
      pass.status='refresh_required';return finish('refresh_required');
    }
    return finish('refresh_required');
  }catch(e){record.errors.push({stage:'scan',error:e.message});return finish(shouldStop()?'cancelled':'failed');}
}
module.exports={CLEAR_SERVER_RISK,SERVER_RISK_MODE,marketScope,knownVeto,collect};
