/* Public data observer for the local paper ledger. No order, key, wallet or signing API. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./core.js'),require('./paper.js'),require('./storage.js'),require('./comparison.js'));
  else {const api=factory(root.HLCore,root.HLPaper,root.HLForwardStorage,root.HLComparison);root.HLForward=api;root.HLForwardController=api.createController({fetch:root.fetch.bind(root),indexedDB:root.indexedDB,navigator:root.navigator,document:root.document,eventTarget:root});}
})(typeof globalThis!=='undefined'?globalThis:this,function(C,P,Storage,Comparison){
  'use strict';
  const API='https://api.hyperliquid.xyz/info',HOUR=3600000,clone=x=>JSON.parse(JSON.stringify(x));
  const PROTOCOL=Object.freeze({id:'hl-forward-v6-A-001',capital:200,riskPct:0.5,maxLeverage:1,maxActive:1,latencyMs:1500,entryWindowMs:30000,maxHoldMs:8*HOUR,pollMs:5000,maxGapMs:20000,trigger:'observed_mark',fill:'observed_L2_VWAP_plus_2bp_AON_limit_entry',feeRate:0.00045,funding:'historical_rate_times_near_boundary_observed_oracle_ESTIMATE',strategy:'v6_six_base_gates_plus_completed_intraday_confirmation_and_manual_stop_guard',ordersEnabled:false});
  function createController(env={}){
    const now=env.now||Date.now,schedule=env.setTimeout||setTimeout,unschedule=env.clearTimeout||clearTimeout,store=env.store||Storage.create(env.indexedDB);
    let account=null,comparison=null,revision=0,scans=[],meta={oracleSamples:[],fundingFetchAt:{},fundingEvidence:[],lastObservedAt:null},readyPromise,running=false,error=null,storageStatus='기기 저장소 확인 전',timer,releaseLock,queue=Promise.resolve(),initialized=false;
    const listeners=new Set(),budget=[];
    const active=()=>account?.signals?.filter(s=>['pending','waiting','entry_pending','open','partial'].includes(s.status))||[];
    const activeCoins=()=>[...new Set([...active().map(s=>s.coin),...(comparison?Comparison.activeCoins(comparison):[])])];
    const allAccounts=()=>[{engine:P,account},...(comparison?Comparison.accounts(comparison):[])].filter(x=>x.account);
    function guardPendingEntries(){
      const pending=allAccounts().filter(x=>x.account.signals.some(s=>s.status==='pending'&&s.plan.signal?.timingExpiresAt!==undefined));
      if(!pending.length)return;
      let risk;try{risk=env.getRiskState?env.getRiskState():env.eventTarget?.HLV6RiskController?.getState?.();}catch(_){}
      const at=now(),known=risk?.available===true&&Array.isArray(risk.blockedSides)&&risk.until&&typeof risk.until==='object';
      for(const side of ['L','S'])if(!known||risk.blockedSides.includes(side)||risk.until[side]>at)for(const x of pending)x.engine.blockPending(x.account,side,known?'manual_same_side_cooldown':'manual_risk_unavailable',at);
    }
    function markAllGaps(reason,time){if(account)P.markGap(account,reason,time);if(comparison)Comparison.markGap(comparison,reason,time);}
    function notify(){const value=snapshot();for(const f of listeners)try{f(value);}catch(e){}}
    function serial(fn){const result=queue.then(fn);queue=result.catch(()=>{});return result;}
    async function persist(extra=[]){
      try{revision=await store.save(revision,{account:P.exportAccount(account),observer:meta,protocol:PROTOCOL,comparison:Comparison.exportState(comparison)},account.events,extra);storageStatus='이 기기에 저장됨';}
      catch(e){storageStatus='저장 실패 · 관찰 중지';error=e.message;running=false;if(timer)unschedule(timer);timer=null;if(releaseLock){releaseLock();releaseLock=null;}throw e;}
    }
    async function init(){
      if(readyPromise)return readyPromise;
      readyPromise=(async()=>{try{
        const saved=await store.load();revision=saved.revision;scans=saved.scans;
        if(saved.payload){
          if(saved.payload.protocol?.id!==PROTOCOL.id)throw Error('다른 모의 정책의 원장입니다. 기존 자료를 보존하고 관찰을 중지합니다.');
          const raw=JSON.parse(saved.payload.account),last=raw.events?.at(-1)?.time;
          if(!Number.isSafeInteger(last)||last>now())throw Error('저장 원장의 시각이 현재 시계와 맞지 않습니다.');
          account=P.importAccount(saved.payload.account,last);meta=saved.payload.observer;
          comparison=saved.payload.comparison?Comparison.importState(saved.payload.comparison,now()):Comparison.create(now());
          if(Comparison.activeCoins(comparison).length)Comparison.markGap(comparison,'페이지 재시작으로 연속 관찰 중단',now());
          if(JSON.stringify(account.events)!==JSON.stringify(saved.events))throw Error('사건 원장과 저장된 계좌가 일치하지 않습니다.');
          if(active().length)P.markGap(account,'페이지 재시작으로 연속 관찰 중단',now());
          P.tick(account,now());
        }else {account=P.createAccount({capital:200,riskPct:0.5,maxLeverage:1,takerFee:0.00045,slippageBps:2},now());comparison=Comparison.create(now());}
        if(!meta||!Array.isArray(meta.oracleSamples)||!meta.fundingFetchAt)throw Error('관찰 메타데이터 형식 오류');
        await persist();initialized=true;
      }catch(e){error=e.message;storageStatus='저장소 확인 실패 · 원자료 보존';initialized=false;}notify();})();return readyPromise;
    }
    async function request(body){
      if(!['metaAndAssetCtxs','l2Book','fundingHistory'].includes(body.type))throw Error('공개 관찰 API 외 요청 금지');
      const weight=body.type==='l2Book'?2:20,t=now();while(budget.length&&t-budget[0].time>=60050)budget.shift();
      if(budget.reduce((s,x)=>s+x.weight,0)+weight>350)throw Error('모의 관찰 API 예산 대기');budget.push({time:t,weight});
      const abort=new AbortController(),timeout=schedule(()=>abort.abort(),4000);
      try{const response=await env.fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',body:JSON.stringify(body),signal:abort.signal});if(!response.ok)throw Error('공개 시세 HTTP '+response.status);return await response.json();}finally{unschedule(timeout);}
    }
    function rememberOracle(coin,price,time){
      const floor=Math.floor(time/HOUR)*HOUR,upcoming=Math.ceil(time/HOUR)*HOUR;
      for(const hour of new Set([floor,upcoming]))if(Math.abs(hour-time)<=5000&&price>0&&Number.isFinite(price)){
        const key=coin+'|'+hour,old=meta.oracleSamples.find(s=>s.key===key);
        const sample={key,coin,hour,price,time,kind:'near_boundary_observation'};
        if(!old||Math.abs(time-hour)<Math.abs(old.time-hour)){
          // Once funding is recorded, evidence is immutable just like its estimated cashflow.
          if(!allAccounts().some(x=>Object.values(x.account.fundingRows||{}).some(r=>r.coin===coin&&r.time===hour))){
            if(!old)meta.oracleSamples.push(sample);else Object.assign(old,sample);
          }
        }
      }
      // Keep the evidence for every historical settlement, including closed positions.
    }
    async function funding(){
      const pending=allAccounts().flatMap(x=>Object.values(x.account.unresolvedFunding||{})),coins=[...new Set(pending.map(x=>x.coin))];
      for(const coin of coins){
        if(now()-(meta.fundingFetchAt[coin]||0)<30000)continue;
        meta.fundingFetchAt[coin]=now();
        const first=Math.min(...pending.filter(x=>x.coin===coin).map(x=>x.time));
        const rows=await request({type:'fundingHistory',coin,startTime:first-5000,endTime:now()});
        if(!Array.isArray(rows))throw Error('확정 펀딩률 응답 오류');
        for(const row of rows){
          const rawTime=Number(row.time),time=Math.round(rawTime/HOUR)*HOUR,oracle=meta.oracleSamples.find(x=>x.coin===coin&&x.hour===time);
          if(!Number.isSafeInteger(rawTime)||Math.abs(rawTime-time)>5000||time>now())continue;
          const evidence={coin,time,rawTime,row:clone(row),receivedAt:now()};
          if(!meta.fundingEvidence.some(x=>x.coin===coin&&x.time===time))meta.fundingEvidence.push(evidence);
          const payment={...row,coin,time,historyRawTime:rawTime,observedAt:evidence.receivedAt};
          P.applyFunding(account,payment,oracle,now());Comparison.applyFunding(comparison,payment,oracle,now());
        }
      }
    }
    async function poll(){
      if(!running)return;
      if(env.document?.hidden){await pause('화면이 숨겨져 관찰 중단');return;}
      try{
        guardPendingEntries();P.tick(account,now());Comparison.tick(comparison,now());const coins=activeCoins();
        if(coins.length){
          // One shared context response and one book per unique coin; both shadows consume identical samples.
          const [rawContext,rawBooks]=await Promise.all([request({type:'metaAndAssetCtxs'}).then(raw=>({raw,receivedAt:now()})),Promise.all(coins.map(async coin=>({coin,raw:await request({type:'l2Book',coin}),receivedAt:now()})))]);
          if(!running||env.document?.hidden)return;
          const [market,ctx]=rawContext.raw;
          for(const rawBook of rawBooks){
            const coin=rawBook.coin,book=C.normalizeBook(rawBook.raw,rawBook.receivedAt),index=market.universe.findIndex(u=>u.name===coin),context=ctx[index];
            if(index<0||market.universe[index].isDelisted||!context)throw Error('활성 종목의 최신 상장·시세 정보 없음: '+coin);
            const markPx=Number(context.markPx),oraclePx=Number(context.oraclePx);
            if(!(markPx>0&&oraclePx>0&&Number.isFinite(markPx)&&Number.isFinite(oraclePx))||now()-rawContext.receivedAt>2500)throw Error('관찰 mark/oracle 가격 누락 또는 지연');
            rememberOracle(coin,oraclePx,rawContext.receivedAt);
            const input={book,markPx,oraclePx,contextReceivedAt:rawContext.receivedAt},time=now();
            guardPendingEntries();P.onObservation(account,input,time);Comparison.observe(comparison,input,time);meta.lastObservedAt=time;
          }
        }
        await funding();await persist();error=null;
      }catch(e){
        error=e.message;
        if(running){markAllGaps('시세·펀딩 조회 실패: '+e.message,now());try{await persist();}catch(ignored){}}
      }
      notify();
      if(running)timer=schedule(()=>serial(poll),PROTOCOL.pollMs);
    }
    async function start(){
      await init();if(!initialized||error&&storageStatus.includes('실패')){notify();return false;}if(running)return true;
      if(env.document?.hidden){error='이 화면을 연 상태에서 관찰을 시작하세요.';notify();return false;}
      if(env.navigator?.locks?.request){
        const acquired=await new Promise(resolve=>{
          env.navigator.locks.request('hl-forward-v6-owner',{ifAvailable:true},lock=>{
            if(!lock){resolve(false);return;}
            return new Promise(done=>{releaseLock=done;resolve(true);});
          }).catch(e=>{error=e.message;resolve(false);});
        });
        if(!acquired){error=error||'다른 탭에서 모의 관찰 중입니다. 한 탭만 사용하세요.';notify();return false;}
      }
      // A paused/reloaded controller never retroactively replays missed quotes.
      running=true;error=null;notify();await serial(poll);return running;
    }
    async function pause(reason='사용자가 모의 관찰 중지'){
      running=false;if(timer)unschedule(timer);timer=null;if(releaseLock){releaseLock();releaseLock=null;}
      if(account){markAllGaps(reason,now());try{await persist();}catch(e){}}notify();
    }
    async function attachScan(record){
      await init();return serial(async()=>{
        if(!initialized)throw Error(error||'모의 기록 저장소를 사용할 수 없습니다.');
        const original=clone(record);if(typeof original.id!=='string'||!original.finishedAt)throw Error('완료된 탐색 기록만 저장할 수 있습니다.');
        if(scans.some(x=>x.id===original.id))return;
        let episode=null,reason=original.selected?(running?'registered':'observer_paused'):'no_selection';
        let pair=null;
        if(original.selected&&running){const at=now();episode=P.register(account,original.selected,at);pair=Comparison.register(comparison,original.selected,original.id,at);guardPendingEntries();reason=episode.status;}
        const row={id:original.id,record:original,paper:{recordedAt:now(),episodeId:episode?.id||null,status:reason},comparison:{pairId:pair?.id||null,status:pair?'registered':reason}};
        await persist([row]);scans.push(row);notify();
        // Polling is serialized with recommendation registration and persistence.
        if(running&&!timer)timer=schedule(()=>serial(poll),0);
        return row;
      });
    }
    function snapshot(){
      const s=account?P.summary(account,now()):{},positions=account?.positions||[],signals=account?.signals||[];
      const episodes=signals.map(x=>{
        const p=positions.find(p=>p.signalId===x.id),outcome=s.outcomes?.find(p=>p.signalId===x.id),exits=account.fills.filter(f=>f.positionId===p?.id&&f.type==='exit'),exitQty=exits.reduce((sum,f)=>sum+f.qty,0);
        return {id:x.id,symbol:x.coin,coin:x.coin,side:x.side,status:outcome?.status||x.status,reason:x.reason||outcome?.reasons?.join('; ')||'',createdAt:x.createdAt,net:outcome?.net??null,netR:outcome?.netR??null,netStatus:outcome?.provisional||outcome?.fundingEstimated?'provisional':'observed',fees:p?.fees??null,funding:p?.funding??null,fundingStatus:outcome?.fundingEstimated?'실제 지급률·금액 추정':outcome?.provisional?'미확정':'시간 경계 없음',openedAt:p?.openedAt||null,closedAt:p?.closedAt||null,plannedQty:x.executionPlan.qty,filledQty:p?.qty??0,remaining:p?.remaining??0,entryPx:p?.entryPx??null,exitPx:exitQty?exits.reduce((sum,f)=>sum+f.qty*f.price,0)/exitQty:null,exitReason:exits.at(-1)?.reason??null,planEntry:x.plan.entry,stop:x.plan.stop,tp1:x.plan.tp1,tp2:x.plan.tp2};
      });
      for(const row of scans)if(row.record.selected&&!row.paper.episodeId)episodes.push({id:row.id,symbol:row.record.selected.plan.coin,side:row.record.selected.plan.side,status:row.paper.status,reason:'관찰 시작 전에 탐색한 추천 · 소급 체결 없음',net:null,fees:null,funding:null});
      const hasPathIssue=s.quality?.reasons?.some(r=>!['funding_estimated','funding_unknown'].includes(r));
      return {ready:initialized,running,status:running?'running':initialized?'paused':'idle',error,storageStatus,protocol:PROTOCOL,initialCapital:200,equity:s.equity??null,cash:account?.cash??null,realizedNet:s.realized??null,unrealizedNet:s.unrealized??null,knownNet:s.knownNet??s.net??null,netStatus:!account?'not_started':s.fundingUnknown?'unresolved':hasPathIssue?'gap':s.netStatus==='observed_paper'?'observed':s.netStatus==='funding_unknown'?'unresolved':s.netStatus||'unresolved',fees:s.fees??null,funding:s.funding??null,fundingUncertain:s.fundingUnknown||0,fundingEstimatedCount:Object.values(account?.fundingRows||{}).length,fundingUnknown:s.fundingUnknown||0,gapCount:account?.events?.filter(e=>e.type==='observation_gap').length||0,verifiedClosedCount:s.closedConfirmed||0,provisionalClosedCount:s.closedProvisional||0,scansCount:scans.length,episodeCount:episodes.length,episodes,updatedAt:now(),quality:s.quality||{},comparison:comparison?Comparison.snapshot(comparison,now()):{mode:'paired_shadow',protocol:Comparison.PROTOCOL,pairs:[]}};
    }
    async function exportData(){await init();await queue;return {schema:'hl-forward-export-v1',exportedAt:now(),protocol:PROTOCOL,account:account?JSON.parse(P.exportAccount(account)):null,observer:clone(meta),scans:clone(scans),comparison:comparison?Comparison.exportState(comparison):null,storageStatus,error};}
    function subscribe(callback){listeners.add(callback);callback(snapshot());return ()=>listeners.delete(callback);}
    function requestPause(reason){running=false;if(timer)unschedule(timer);timer=null;return serial(()=>pause(reason));}
    env.document?.addEventListener('visibilitychange',()=>{if(env.document.hidden)requestPause('화면 숨김·휴대폰 잠금으로 관찰 중단');});
    env.eventTarget?.addEventListener('pagehide',()=>{running=false;if(account)markAllGaps('페이지 종료로 관찰 중단',now());persist().catch(()=>{});});
    return {start,pause:()=>requestPause('사용자가 모의 관찰 중지'),attachScan,exportData,snapshot,subscribe,init};
  }
  return {createController,PROTOCOL};
});
