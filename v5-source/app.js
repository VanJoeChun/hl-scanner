/* Mobile screening snapshots. Public info API only; no trading, signing or wallet code. */
(() => {
  'use strict';
  const C=window.HLCore,S=window.HLSelection,Cache=window.HLCandleCache,$=id=>document.getElementById(id);
  const VERSION='hl-mobile-v5.0.0',STORE='hl_mobile_v5_history',DEMO=new URLSearchParams(location.search).get('demo');
  const API='https://api.hyperliquid.xyz/info',ALLOWED=new Set(['metaAndAssetCtxs','candleSnapshot','l2Book']);
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clock=t=>new Date(t).toLocaleTimeString('ko-KR',{hour12:false});
  const utc=t=>new Date(t).toISOString().replace('T',' ').replace('.000Z',' UTC');
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  let busy=false,serial=0,controller=null,history=[],recoveryRaw=null,storageFault=false,displayed=null,displaySignature='',btcContext=null;
  const budget=[];
  let persistentStore;
  try{if(window.indexedDB)persistentStore=Cache.createIndexedDBStore(window.indexedDB);}catch(e){}
  const candleData=Cache.create({store:persistentStore,now:()=>Date.now(),fetchRows:(coin,interval,startTime,endTime,token)=>post({type:'candleSnapshot',req:{coin,interval,startTime,endTime}},token)});
  let slot=Promise.resolve();
  function settings(){
    const s={...C.DEFAULTS,capital:200,riskPct:.5,minVolume:+$('minVolumeM').value*1e6,universeLimit:+$('universeLimit').value};
    if(!Number.isFinite(s.capital)||s.capital<10||s.capital>1e6||!Number.isFinite(s.riskPct)||s.riskPct<.05||s.riskPct>5||!Number.isFinite(s.minVolume)||s.minVolume<0||s.minVolume>1e12||![0,20,50].includes(s.universeLimit))throw Error('탐색 범위·자금 설정을 확인하세요.');
    return s;
  }
  function check(token){if(token!==serial||controller?.signal.aborted)throw Error('탐색을 중단했습니다.');}
  // Conservative rolling weight budget (headroom for other public requests on this IP).
  async function reserve(weight,token){
    if(weight>650)throw Error('최종 확인 대상이 너무 많습니다. 탐색 범위를 줄여 다시 시도하세요.');
    const task=slot.then(async()=>{
      while(true){check(token);const now=Date.now();while(budget.length&&now-budget[0].at>=60050)budget.shift();
        if(budget.reduce((a,b)=>a+b.weight,0)+weight<=650){budget.push({at:now,weight});return;}
        $('status').textContent='공개 API 제한을 지키며 잠시 기다리는 중…';await wait(500);
      }
    });slot=task.catch(()=>{});return task;
  }
  async function post(body,token,{reserved=false,timeoutMs=9000,attempts=3}={}){
    if(DEMO)throw Error('데모는 네트워크를 사용하지 않습니다.');
    if(!ALLOWED.has(body.type))throw Error('허용하지 않은 API');
    let last;
    for(let i=0;i<attempts;i++){
      let weight=body.type==='l2Book'?2:20;
      if(body.type==='candleSnapshot'){
        const ms=C.intervals[body.req.interval],expected=Math.min(5000,Math.ceil((body.req.endTime-body.req.startTime)/ms)+2);
        weight+=Math.max(1,Math.ceil(expected/60));
      }
      if(!reserved)await reserve(weight,token);check(token);
      const timeout=new AbortController(),abort=()=>timeout.abort(),timer=setTimeout(abort,timeoutMs),parent=controller;
      parent.signal.addEventListener('abort',abort,{once:true});
      try{
        const r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',body:JSON.stringify(body),signal:timeout.signal});
        check(token);if(!r.ok)throw Error('시세 API HTTP '+r.status);const value=await r.json();check(token);return value;
      }catch(e){check(token);last=e;}finally{clearTimeout(timer);parent.signal.removeEventListener('abort',abort);}
      if(i+1<attempts)await wait(1000*(i+1));
    }
    throw last;
  }
  async function candles(coin,iv,asOf,token){
    check(token);const rows=await candleData.get(coin,iv,asOf,token);check(token);return rows;
  }
  async function writeHistory(record){
    // Notify the append-only forward ledger even if the separate scan-history store fails.
    // Older offline adapters have neither EventTarget nor CustomEvent.
    if(typeof window.dispatchEvent==='function'&&typeof window.CustomEvent==='function')window.dispatchEvent(new window.CustomEvent('hl:scan-completed',{detail:record}));
    history.push(record);$('historyCount').textContent=`탐색 ${history.length}회 기록 · 마지막 ${clock(record.finishedAt)}`;
    if(DEMO||storageFault)return;
    const persist=()=>{try{
      // Merge other-tab append-only records instead of overwriting their newer observations.
      const raw=localStorage.getItem(STORE),saved=raw?JSON.parse(raw):[];
      if(!Array.isArray(saved))throw Error('저장 형식 오류');
      const map=new Map([...saved,...history].map(r=>[r.id,r]));history=Array.from(map.values()).sort((a,b)=>a.startedAt-b.startedAt);
      localStorage.setItem(STORE,JSON.stringify(history));$('historyCount').textContent=`탐색 ${history.length}회 기록 · 마지막 ${clock(record.finishedAt)}`;
    }catch(e){storageFault=true;$('error').textContent='기록 저장 실패. 화면의 조회 결과는 볼 수 있지만 기록 JSON을 먼저 저장하세요.';}};
    try{if(typeof navigator!=='undefined'&&navigator.locks?.request)await navigator.locks.request(STORE,persist);else persist();}
    catch(e){storageFault=true;$('error').textContent='브라우저의 기록 잠금을 사용할 수 없습니다. 기록 JSON을 저장하세요.';}
  }
  function btcTrend(context,at=Date.now()){
    const d=context?.btcDaily;
    if(!d||![d.close,d.ema50].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0)||!Number.isSafeInteger(d.closedAt)||d.closedAt>=at)return {direction:'unknown',stale:false,daily:d};
    return {direction:d.close>d.ema50?'up':d.close<d.ema50?'down':'equal',stale:d.closedAt!==Math.floor(at/86400000)*86400000-1,daily:d};
  }
  function renderBtcTrend(context){
    const node=$('btcTrend'),detail=$('btcTrendDetail');if(!node||!detail)return;
    const {direction,stale,daily:d}=btcTrend(context);
    node.textContent=direction==='unknown'?'BTC 추세 확인 전':`BTC ${direction==='up'?'상승 추세 · 일봉 종가 > EMA50':direction==='down'?'하락 추세 · 일봉 종가 < EMA50':'일봉 종가 = EMA50 · 중립'}${stale?' · 이전 일봉 자료':''}`;
    node.className=direction==='up'?'trend-up':direction==='down'?'trend-down':'muted';
    detail.textContent=direction==='unknown'?'탐색하면 마지막 완료 일봉을 확인합니다.':`종가 ${d.close.toLocaleString('en-US',{maximumFractionDigits:2})} / EMA50 ${d.ema50.toLocaleString('en-US',{maximumFractionDigits:2})} · 마감 ${utc(d.closedAt+1)}${stale?' · 새 완료 일봉 재조회 필요':''}`;
  }
  function trendWarning(side,context,at){
    const t=btcTrend(context,at);
    if(t.direction==='unknown'||t.stale)return '<p class="trend-warning">BTC 최신 완료 일봉을 확인하지 못해 역방향 여부를 판단할 수 없습니다.</p>';
    if(side==='L'&&t.direction==='down'||side==='S'&&t.direction==='up')return `<p class="trend-warning">주의: BTC ${t.direction==='down'?'하락':'상승'} 추세 중 ${side==='L'?'롱':'숏'} · BTC 추세와 반대 방향의 추천입니다.</p>`;
    return '';
  }
  function empty(title,detail){displayed=null;displaySignature='';$('result').innerHTML=`<div class="card empty"><h2>${esc(title)}</h2><p class="muted">${esc(detail)}</p></div>`;}
  function directionPanel(x,d){
    if(!x)return '';
    const list=(t,a)=>a&&a.length?`<p class="muted"><b>${t}</b> ${a.map(esc).join(' · ')}</p>`:'';
    const rel=x.verdict===0?'판단 유보':x.verdict===d?'추천 방향과 같음':'추천 방향과 반대';
    return `<details class="direction" open><summary>방향 판단(관찰용): <b>${esc(x.label)}</b> · ${rel}</summary>${list('근거',x.pros)}${list('반대 근거',x.cons)}${list('유보 사유',x.abstain)}<p class="muted">규칙: 일봉·4시간·BTC 방향이 모두 같을 때만 판단. 2026년 1~10월 미사용 구간 검증에서 v4보다 나아지지 않았습니다(방향 정확도 약 50%). 진입 판단에 쓰지 말고 기록·비교용으로만 보세요.</p></details>`;
  }
  function renderPick(candidate,record){
    const p=candidate.plan,s=p.signal,d=p.side==='L'?1:-1,f=x=>C.priceString(x,p.szDecimals);
    const readiness=candidate.selection.ready?'진입 구간 도달 · 현재 호가 재확인':'진입가 도달 대기';
    const dataTimes=s.closedTimes?`<details><summary>데이터 시각</summary><dl class="facts">${['1d','4h','1h','15m'].map(iv=>`<div><dt>${iv} 완료 시각</dt><dd>${esc(utc(s.closedTimes[iv]+1))}</dd></div>`).join('')}<div><dt>펀딩 조회</dt><dd>${esc(utc(s.fundingObservedAt))}</dd></div></dl></details>`:'';
    const warning=trendWarning(p.side,record.marketContext,record.asOf??s.asOf);
    displayed={candidate,record,shownAt:Date.now()};
    $('result').innerHTML=`<article class="card" id="pick"><div class="top"><span class="muted">이번 탐색의 1순위</span><span class="tag ${d===1?'long':'short'}">${d===1?'롱':'숏'}</span></div><h2 class="coin">${esc(p.coin)}</h2>${warning}${directionPanel(record.direction,d)}<p class="state" id="pickState">${readiness}</p><dl class="prices"><div><dt>진입 기준</dt><dd>${f(p.entry)}</dd></div><div class="stop"><dt>손절</dt><dd>${f(p.stop)}</dd></div><div class="profit"><dt>1차 익절 · 절반</dt><dd>${f(p.tp1)}</dd></div></dl><p class="secondary-price">2차 익절 · 나머지 ${f(p.tp2)}</p><p class="muted">조회 당시 매수 호가 ${f(p.book.bids[0].px)} / 매도 호가 ${f(p.book.asks[0].px)}</p><p class="reason">완료봉 6개 조건 충족<br>진입가 근처 · 스프레드 ${candidate.selection.spreadBps.toFixed(1)}bp</p><p class="timestamp">호가 ${esc(clock(p.book.time))} · 완료봉 기준 ${esc(clock(s.asOf))}<br>상장 ${record.listedCount??record.scopeCount}개 중 ${record.scopeCount}개 분석 · 최종 적합 ${record.validCount}개${record.errors.length?' · 자료 오류 '+record.errors.length+'개':''}</p><p id="freshness"></p>${dataTimes}<details><summary>수량·위험 계산</summary><dl class="facts"><div><dt>모의 기준 자금</dt><dd>${p.settings.capital} USDC</dd></div><div><dt>수량 (1차 / 2차)</dt><dd>${p.qty} (${p.half} / ${p.rest})</dd></div><div><dt>비용 포함 예상 손절</dt><dd>−${p.estimatedLoss.toFixed(3)} USDC</dd></div><div><dt>두 익절 완료 시 계산 손익</dt><dd>${p.netAtTargets.toFixed(3)} USDC</dd></div></dl><p class="muted">가격 단위·수수료·슬리피지·예상 펀딩을 반영한 계획입니다. 갭이나 장기 보유 비용으로 실제 손실이 더 커질 수 있습니다.</p></details></article>`;
    updateAge();
  }
  function updateAge(){
    renderBtcTrend(btcContext);
    if(!displayed)return;
    const p=displayed.candidate.plan,now=Date.now(),age=Math.max(0,Math.floor((now-p.book.receivedAt)/1000)),newBar=p.signal.closedTimes&&!C.signalIsCurrent(p.signal,now),expired=age>=30||newBar;
    const signature=age+'|'+expired+'|'+newBar;if(signature===displaySignature)return;displaySignature=signature;
    if($('freshness'))$('freshness').textContent=newBar?'새 봉이 마감되어 재탐색 필요':expired?'가격 조회 후 30초가 지났습니다. 다시 탐색하세요.':`조회 당시 계획 · ${age}초 경과 · 가격이 달라지면 재탐색`;
    if($('pickState')&&expired)$('pickState').textContent=newBar?'새 봉이 마감되어 재탐색 필요':'조회 결과 만료 · 다시 탐색하세요';
    if($('pick'))$('pick').className='card'+(expired?' expired':'');
  }
  function enoughDepth(plan){
    const b=plan.book,q=plan.qty;
    return b.bids.reduce((s,l)=>s+l.sz,0)>=q&&b.asks.reduce((s,l)=>s+l.sz,0)>=q;
  }
  function marketScope(snapshot,config){
    const [meta,ctx]=snapshot;
    const listed=meta.universe.map((u,i)=>({...u,funding:+ctx[i]?.funding,volume24h:+ctx[i]?.dayNtlVlm})).filter(u=>!u.isDelisted);
    let universe=listed.filter(u=>Number.isFinite(u.volume24h)&&u.volume24h>=config.minVolume).sort((a,b)=>b.volume24h-a.volume24h||a.name.localeCompare(b.name));
    const eligibleCount=universe.length;if(config.universeLimit)universe=universe.slice(0,config.universeLimit);
    return {listedCount:listed.length,volumeExcludedCount:listed.length-eligibleCount,eligibleCount,scopeCount:universe.length,limitedCount:eligibleCount-universe.length,universe,identity:JSON.stringify(universe.map(u=>u.name).sort())};
  }
  async function scan(){
    if(busy){serial++;controller.abort();return;}
    let config;try{config=settings();}catch(e){$('error').textContent=e.message;return;}
    if(DEMO){demo(config);return;}
    busy=true;const token=++serial;controller=new AbortController();$('scan').textContent='탐색 중 · 중지';$('error').textContent='';$('progress').style.width='0';empty('롱·숏 후보를 비교하고 있습니다.','완료봉을 확인한 뒤 최신 호가로 1개를 고릅니다.');
    const cacheBefore={...candleData.stats},startedAt=Date.now();
    const record={id:VERSION+'|'+startedAt+'|'+Math.random().toString(36).slice(2),version:VERSION,policy:S.POLICY,startedAt,asOf:startedAt,settings:config,scopeCount:0,rows:[],errors:[],selected:null,finishedAt:null,status:'running',screeningPasses:[]};
    const maxPasses=3;
    function rescreen(pass,reason){
      pass.finishedAt=Date.now();pass.outcome='rescreen';pass.restartReason=reason;
      record.selected=null;record.candidates=[];record.excluded=[];record.validCount=0;
      if(pass.number>=maxPasses){
        record.status='refresh_required';pass.outcome='refresh_required';
        empty('시세 갱신 대기','탐색 중 완료봉이나 적격 종목이 계속 바뀌어 최신 기준을 확정하지 못했습니다. 다시 탐색하세요.');return false;
      }
      $('status').textContent='완료봉·적격 종목이 갱신되어 전체 조건을 다시 확인하는 중…';return true;
    }
    try{
      let snapshot=await post({type:'metaAndAssetCtxs'},token),snapshotAt=Date.now();
      for(let passNumber=1;passNumber<=maxPasses;passNumber++){
        check(token);
        // The cutoff is established after metadata receipt, never before a potentially slow request.
        const asOf=Date.now(),scope=marketScope(snapshot,config);
        const pass={number:passNumber,asOf,marketObservedAt:snapshotAt,listedCount:scope.listedCount,volumeExcludedCount:scope.volumeExcludedCount,eligibleCount:scope.eligibleCount,scopeCount:scope.scopeCount,limitedCount:scope.limitedCount,symbols:scope.universe.map(u=>u.name),rows:[],errors:[],candidates:[],excluded:[],outcome:'screening'};
        record.screeningPasses.push(pass);
        Object.assign(record,{asOf,listedCount:pass.listedCount,volumeExcludedCount:pass.volumeExcludedCount,eligibleCount:pass.eligibleCount,scopeCount:pass.scopeCount,limitedCount:pass.limitedCount,rows:pass.rows,errors:pass.errors,candidates:pass.candidates,excluded:pass.excluded,selected:null,validCount:0});
        $('progress').style.width='0';
        const universe=scope.universe;
        if(!universe.length){record.status='no_eligible';pass.outcome=record.status;pass.finishedAt=Date.now();empty('진입 대기','설정한 범위에 거래대금 기준을 충족한 종목이 없습니다.');return;}
        const btc=await candles('BTC','1d',asOf,token),btc14=btc.at(-1).c/btc.at(-15).c-1,queue=universe.slice(),screened=[],dirFrames=new Map();let done=0;pass.breadth={up:0,total:0,basis:'일봉 종가 > EMA50, 탐색 범위 내'};
        const btcCloses=btc.map(k=>k.c),btc20=C.emaLast(btcCloses,20),btc50=C.emaLast(btcCloses,50),btcClose=btcCloses.at(-1);
        pass.marketContext={asOf,btcDaily:{closedAt:btc.at(-1).T,close:btcClose,ema20:btc20,ema50:btc50,atr14:C.atr(btc),return14d:btc14,closeVsEma50:btcClose>btc50?'up':btcClose<btc50?'down':'equal',regime:btcClose>btc50&&btc20>btc50?'up':btcClose<btc50&&btc20<btc50?'down':'mixed'}};
        record.marketContext=pass.marketContext; // Descriptive evidence only; never an additional gate.
        btcContext=record.marketContext;renderBtcTrend(btcContext);
        async function worker(){
          while(queue.length){check(token);const u=queue.shift();
            try{
              const frames={'1d':u.name==='BTC'?btc:await candles(u.name,'1d',asOf,token)};
              const dc=frames['1d'].map(k=>k.c),e20=C.emaLast(dc,20),e50=C.emaLast(dc,50);pass.breadth.total++;if(dc.at(-1)>e50)pass.breadth.up++;const side=dc.at(-1)>e50&&e20>e50?'L':dc.at(-1)<e50&&e20<e50?'S':null;
              let stage=!side?'daily_mixed':side==='L'&&dc.at(-1)/dc.at(-15)-1-btc14<=0?'relative_strength':null;
              if(!stage){
                frames['1h']=await candles(u.name,'1h',asOf,token);const oc=frames['1h'].map(k=>k.c),o20=C.emaLast(oc,20),o50=C.emaLast(oc,50);
                if(side==='L'?!(o20>o50&&oc.at(-1)>o50):!(o20<o50&&oc.at(-1)<o50))stage='hourly_mixed';
              }
              if(!stage){
                frames['15m']=await candles(u.name,'15m',asOf,token);
                const qc=frames['15m'].map(k=>k.c),q20=C.emaLast(qc,20),q50=C.emaLast(qc,50);
                if(side==='L'?q20<=q50:q20>=q50)pass.rows.push({coin:u.name,stage:'quarter_mixed',side,ema20:q20,ema50:q50});
                else{
                  frames['4h']=await candles(u.name,'4h',asOf,token);dirFrames.set(u.name,{d1:frames['1d'],h4:frames['4h']});
                  const signal=C.evaluate({...u,funding:Number.isFinite(u.funding)?u.funding:0},frames,btc,asOf);pass.rows.push({coin:u.name,stage:'evaluated',signal,volume24h:u.volume24h,fundingFinalCheckPending:true});
                  if(signal&&signal.criteria.filter(k=>k.name!=='현재 펀딩').every(k=>k.pass))screened.push({signal,volume24h:u.volume24h});
                }
              }else pass.rows.push({coin:u.name,stage,side});
            }catch(e){check(token);pass.errors.push({coin:u.name,error:e.message});pass.rows.push({coin:u.name,stage:'data_error'});}
            done++;$('progress').style.width=(done/universe.length*85)+'%';$('status').textContent=`상장 ${pass.listedCount}개 중 ${done}/${universe.length}개 확인 · 추세 조건 통과 ${screened.length}개`;
          }
        }
        await Promise.all([worker(),worker()]);check(token);
        $('status').textContent='최신 완료봉·종목 범위·펀딩·진입 가격을 확인하는 중…';
        // Validate even a no-match screen: a new bar or newly eligible coin can change that result.
        await reserve(20+2*screened.length,token);
        const freshSnapshot=await post({type:'metaAndAssetCtxs'},token,{reserved:true,attempts:1}),fundingAt=Date.now(),freshScope=marketScope(freshSnapshot,config);
        pass.validationObservedAt=fundingAt;pass.validationSymbols=freshScope.universe.map(u=>u.name);
        const validationAt=Date.now();
        if(!C.sameCompletedWindow(asOf,validationAt)||scope.identity!==freshScope.identity){
          const reason=!C.sameCompletedWindow(asOf,validationAt)?'completed_window_changed':'eligible_membership_changed';
          if(!rescreen(pass,reason))return;snapshot=freshSnapshot;snapshotAt=fundingAt;continue;
        }
        pass.validationCounts=Object.fromEntries(['listedCount','volumeExcludedCount','eligibleCount','scopeCount','limitedCount'].map(k=>[k,freshScope[k]]));
        Object.assign(record,pass.validationCounts);
        if(!screened.length){record.status=pass.errors.length?'partial_no_match':'no_match';pass.outcome=record.status;pass.finishedAt=Date.now();empty('진입 대기',pass.errors.length?'확인된 자료에서 조건을 만족한 후보가 없습니다. 일부 종목은 데이터 오류로 제외했습니다.':'완료봉 6개 조건을 모두 만족하는 후보가 없습니다.');return;}
        const [freshMeta,freshCtx]=freshSnapshot;
        const candidates=await Promise.all(screened.map(async c=>{
          try{
            const i=freshMeta.universe.findIndex(u=>u.name===c.signal.coin),asset=freshMeta.universe[i],context=freshCtx[i];
            if(i<0||asset.isDelisted)throw Error('상장 정보가 변경되었습니다.');
            const volume24h=+context?.dayNtlVlm;
            if(!Number.isFinite(volume24h)||volume24h<config.minVolume)throw Error('최신 거래대금 조건을 충족하지 않습니다.');
            const signal=JSON.parse(JSON.stringify(c.signal));signal.funding=+context.funding;signal.fundingObservedAt=fundingAt;
            signal.szDecimals=Number(asset.szDecimals);signal.maxLeverage=Number(asset.maxLeverage);
            const gate=signal.criteria.find(k=>k.name==='현재 펀딩');gate.value=signal.funding;gate.pass=signal.side==='L'?signal.funding<1e-4:signal.funding>-2e-5;signal.score=signal.criteria.filter(k=>k.pass).length;
            const raw=await post({type:'l2Book',coin:signal.coin},token,{reserved:true,timeoutMs:1800,attempts:1}),now=Date.now(),book=C.normalizeBook(raw,now),plan=C.buildPlan(signal,book,config,now);
            const candidate={signal,plan,volume24h};if(plan.valid&&!enoughDepth(plan))candidate.error='모의 수량에 비해 호가 깊이가 부족합니다.';return candidate;
          }catch(e){check(token);pass.errors.push({coin:c.signal.coin,error:e.message});return {...c,error:e.message};}
        }));
        check(token);pass.candidates=candidates;
        const decisionAt=Date.now();
        if(!C.sameCompletedWindow(asOf,decisionAt)){
          if(!rescreen(pass,'completed_window_changed_during_quotes'))return;
          snapshot=await post({type:'metaAndAssetCtxs'},token);snapshotAt=Date.now();continue;
        }
        const ranked=S.rankCandidates(candidates,decisionAt);pass.excluded=ranked.excluded.map(x=>({coin:x.candidate.signal?.coin,reasons:x.reasons}));
        record.candidates=pass.candidates;record.excluded=pass.excluded;record.validCount=ranked.ranked.length;
        const displayAt=Date.now();
        if(!C.sameCompletedWindow(asOf,displayAt)||(ranked.selected&&!C.signalIsCurrent(ranked.selected.plan.signal,displayAt))){
          if(!rescreen(pass,'completed_window_changed_before_display'))return;
          snapshot=await post({type:'metaAndAssetCtxs'},token);snapshotAt=Date.now();continue;
        }
        if(ranked.selected){
          const inspected=S.inspect(ranked.selected,displayAt);
          pass.displayCheck={at:displayAt,coin:ranked.selected.plan.coin,reasons:inspected.reasons};
          if(inspected.reasons.length){
            pass.excluded.push({coin:ranked.selected.plan.coin,reasons:inspected.reasons});
            record.selected=null;record.validCount=0;record.status='refresh_required';pass.outcome=record.status;pass.finishedAt=Date.now();
            empty('시세 갱신 대기','최종 표시 전에 시세의 유효성을 확인하지 못했습니다. 다시 탐색하세요.');return;
          }
        }
        if(!ranked.selected){record.status=pass.errors.length?'partial_no_entry':'no_entry';pass.outcome=record.status;pass.finishedAt=Date.now();empty('진입 대기','조건을 통과한 종목도 현재 진입 거리·스프레드·호가·위험 검사를 만족하지 못했습니다.');return;}
        record.selected=ranked.selected;{const fr=dirFrames.get(ranked.selected.plan.coin);record.direction=window.HLDirection?window.HLDirection.judge({coin:ranked.selected.plan.coin,d1:fr&&fr.d1,h4:fr&&fr.h4,btcD1:btc,breadth:pass.breadth,v4Side:ranked.selected.plan.side,asOf}):null;}record.status=pass.errors.length?'partial_selected':'selected';pass.outcome=record.status;pass.finishedAt=Date.now();renderPick(ranked.selected,record);return;
      }
    }catch(e){record.status=token!==serial||controller.signal.aborted?'cancelled':'failed';record.errors.push({error:e.message});const pass=record.screeningPasses.at(-1);if(pass&&pass.outcome==='screening'){pass.outcome=record.status;pass.finishedAt=Date.now();}empty(record.status==='cancelled'?'탐색 중지':'시세 확인 실패',record.status==='cancelled'?'원할 때 다시 탐색하세요.':'최신 가격을 확인하지 못했습니다. 다시 탐색하세요.');}
    finally{
      record.cache=Object.fromEntries(Object.entries(candleData.stats).map(([key,value])=>[key,value-(cacheBefore[key]||0)]));
      record.finishedAt=Date.now();await writeHistory(record);busy=false;$('scan').textContent='다시 탐색';$('progress').style.width=record.status==='cancelled'?'0':'100%';
      $('status').textContent=`${clock(record.finishedAt)} 조회 · 상장 ${record.listedCount??0}개 중 ${record.scopeCount}개 분석 · 거래대금 조건 제외 ${record.volumeExcludedCount??0}개${record.limitedCount?' · 선택 범위 제외 '+record.limitedCount+'개':''} · ${record.errors.length?'자료 오류 '+record.errors.length+'건':'완료봉 기준 고정'}`;
      $('cacheStatus').textContent=`소요 ${((record.finishedAt-record.startedAt)/1000).toFixed(1)}초 · 완료봉 재사용 ${(record.cache.memoryHits||0)+(record.cache.diskHits||0)}건 · 증분 갱신 ${record.cache.deltaFetches||0}건 · 전체 갱신 ${record.cache.coldFetches||0}건${record.cache.storageErrors?' · 기기 저장 제한으로 이 탭에서만 재사용':''}`;
    }
  }
  function demo(config){
    const now=Date.now(),side=DEMO==='short'?'S':'L',signal={coin:side==='L'?'DEMO-L':'DEMO-S',side,score:6,criteria:Array.from({length:6},(_,i)=>({name:['일봉','상대강도/4시간','과열','펀딩','1시간','15분'][i],pass:true})),asOf:now,closedAt:Math.floor(now/9e5)*9e5-1,fundingObservedAt:now,q20:100,o20:side==='L'?99.8:100.2,atr1h:.5,szDecimals:2,maxLeverage:10,funding:.00001};
    const book={coin:signal.coin,time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]},plan=C.buildPlan(signal,book,config,now),ranked=S.rankCandidates([{signal,plan,volume24h:1e8}],now);
    const record={id:VERSION+'|demo|'+now,version:VERSION,startedAt:now,finishedAt:now,status:DEMO==='none'?'no_match':'selected',scopeCount:20,validCount:ranked.ranked.length,errors:[],selected:DEMO==='none'?null:ranked.selected};
    if(record.selected)renderPick(record.selected,record);else empty('진입 대기','기준에 맞는 후보가 없는 합성 예제입니다.');writeHistory(record);$('status').textContent='합성 예제 · 실제 시세 조회 없음';
  }
  async function exportHistory(){
    let forward;
    try{if(!DEMO&&typeof window.HLForwardController?.exportData==='function')forward=await window.HLForwardController.exportData();}
    catch(e){$('error').textContent='모의 관찰 원장을 내보내지 못했습니다. 탐색 기록만 저장했습니다. '+e.message;forward={exportError:e.message};}
    const blob=new Blob([JSON.stringify({version:VERSION,exportedAt:Date.now(),policy:S.POLICY,...(storageFault&&recoveryRaw?{recoveryRaw}:{}),history,...(forward?{forward}:{})},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='hl-mobile-v5-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  try{if(!DEMO){recoveryRaw=localStorage.getItem(STORE);const saved=recoveryRaw?JSON.parse(recoveryRaw):[];if(!Array.isArray(saved))throw Error('기록 형식 오류');history=saved;$('historyCount').textContent=`탐색 ${history.length}회 기록`;btcContext=history.slice().reverse().find(r=>r.marketContext?.btcDaily)?.marketContext??null;renderBtcTrend(btcContext);}}
  catch(e){storageFault=true;$('error').textContent='이전 기록을 읽을 수 없어 덮어쓰기를 막았습니다. JSON을 저장하세요.';}
  $('scan').addEventListener('click',scan);$('export').addEventListener('click',exportHistory);
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&busy){serial++;controller.abort();}else if(!document.hidden)updateAge();});
  setInterval(updateAge,1000);
  if(DEMO){$('demo').classList.remove('hidden');demo(settings());}
})();
