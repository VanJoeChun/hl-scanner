/* Public market-data only. There is deliberately no exchange/signing/wallet path. */
(() => {
  'use strict';
  const C = window.HLCore, P = window.HLPaper, $ = id => document.getElementById(id);
  const DEMO = new URLSearchParams(location.search).get('demo') === '1';
  const STORE = 'hl_scanner_v2_accounts_1', LEASE = 'hl_scanner_v2_observer_1';
  const API = 'https://api.hyperliquid.xyz/info';
  const ALLOWED = new Set(['metaAndAssetCtxs', 'candleSnapshot', 'l2Book', 'fundingHistory']);
  const owner = crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
  const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money = x => Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(3) : '—';
  const time = x => x ? new Date(x).toISOString().replace('T',' ').replace('.000Z',' UTC') : '—';
  const pause = ms => new Promise(r => setTimeout(r, ms));
  let data = {schema:1,active:null,accounts:[]}, running = false, busy = false, polling = false, storageFault = false;
  let lastFundingQuery = 0, lastContext = 0, lastPoll = 0, recentErrors = [];
  let candidates = [], oracleSamples = {}, scanRows = [], scanId = '', demoStep = 0, externallyChanged = false, epoch = 0, recoveryRaw = null;
  const number = (x,n=3) => Number.isFinite(x) ? x.toFixed(n) : '—';
  const configured = () => ({...C.DEFAULTS, capital:+$('capital').value, riskPct:+$('riskPct').value,
    totalRiskPct:+$('totalRiskPct').value, maxLeverage:+$('maxLeverage').value,
    minVolume:+$('minVolumeM').value*1e6, takerFee:+$('feePct').value/100,
    slippageBps:+$('slippageBps').value, holdHours:+$('holdHours').value});
  const keys = ['capital','riskPct','totalRiskPct','maxLeverage','minVolume','takerFee','slippageBps','holdHours'];
  const same = (a,b) => keys.every(k => a[k] === b[k]);
  const current = () => data.accounts.find(a => a.id === data.active);
  function error(message) { $('error').textContent = String(message || ''); }
  function settingsValid(s) {
    if (keys.some(k => !Number.isFinite(s[k]))) throw Error('설정에 유효한 숫자를 입력하세요.');
    if (s.capital<10 || s.riskPct<0.05 || s.riskPct>5 || s.totalRiskPct<s.riskPct || s.totalRiskPct>10 || s.maxLeverage<0.1 || s.maxLeverage>3 || s.minVolume<0 || s.takerFee<0 || s.takerFee>0.01 || s.slippageBps<0 || s.slippageBps>100 || s.holdHours<1 || s.holdHours>168) throw Error('설정 범위를 확인하세요. 총 위험 한도는 건별 한도 이상이어야 합니다.');
    return s;
  }
  function loadSettings(s) {
    for(const k of ['capital','riskPct','totalRiskPct','maxLeverage','slippageBps','holdHours']) $(k).value=s[k];
    $('minVolumeM').value=s.minVolume/1e6; $('feePct').value=s.takerFee*100;
  }
  function lease() {
    if(DEMO) return true;
    if(externallyChanged || storageFault)return false;
    try {
      const l=JSON.parse(localStorage.getItem(LEASE)||'null');
      if(l && l.owner!==owner && Date.now()-l.at<15000) return false;
      localStorage.setItem(LEASE,JSON.stringify({owner,at:Date.now()}));
      return JSON.parse(localStorage.getItem(LEASE)).owner===owner;
    } catch(e) { storageFault=true; error('저장소를 사용할 수 없어 기록을 중단했습니다. JSON을 저장한 뒤 저장 가능한 브라우저로 여세요.'); return false; }
  }
  function save() {
    if(DEMO || externallyChanged || storageFault) return;
    if(!lease())return;
    try { localStorage.setItem(STORE,JSON.stringify(data)); }
    catch(e) { storageFault=true; running=false;epoch++;P.markGap(current(),'브라우저 기록 저장 실패',Date.now());error('기록 저장 실패: 저장 공간 또는 브라우저 권한을 확인하세요. 새 진입을 중단했습니다. 지금 전체 JSON을 저장하세요.'); }
  }
  function newAccount() {
    if(running || busy) {error('탐색 완료·관찰 중지 후 새 계좌를 만드세요. 기존 계좌의 관측 공백은 기록됩니다.');return;}
    if(!lease()) {error('다른 탭이 기록 중입니다. 그 탭에서 관찰을 중지하세요.');return;}
    try {
      const s=settingsValid(configured()), a=P.createAccount(s,Date.now());
      error('');a.scans=[];data.accounts.push(a);data.active=a.id;candidates=[];epoch++;save();render();renderCandidates();
    } catch(e) {error(e.message);}
  }
  async function post(body) {
    if(DEMO) throw Error('데모에서는 네트워크를 사용하지 않습니다.');
    if(!ALLOWED.has(body.type)) throw Error('허용하지 않은 API 유형');
    for(let i=0;i<3;i++) {
      const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),9000);
      try {
        const r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal,credentials:'omit',cache:'no-store'});
        if(!r.ok) throw Error('공개 시세 HTTP '+r.status);
        return await r.json();
      } catch(e) { if(i===2) throw e; }
      finally {clearTimeout(timer);}
      await pause(700*(i+1));
    }
  }
  async function getBook(coin) {
    const raw=await post({type:'l2Book',coin}), now=Date.now();
    const book=C.normalizeBook(raw,now);
    if(!C.freshBook(book,now)) throw Error(coin+' 호가가 오래되었거나 시간이 맞지 않습니다.');
    return book;
  }
  async function getFrames(coin,asOf) {
    const intervals=['1d','4h','1h','15m'], frames={};
    // Sequential per worker limits public request pressure. Every frame uses this fixed cutoff.
    for(const iv of intervals) {
      const span={'1d':864e5,'4h':144e5,'1h':36e5,'15m':9e5}[iv];
      const raw=await post({type:'candleSnapshot',req:{coin,interval:iv,startTime:asOf-220*span,endTime:asOf}});
      frames[iv]=C.closedCandles(raw,iv,asOf,150);
    }
    return frames;
  }
  function observeOracles(meta,contexts,receivedAt) {
    // /info has no exchange timestamp for oraclePx: receipt-time approximation, explicitly exported.
    meta.universe.forEach((u,i)=>{
      const price=+contexts[i]?.oraclePx;
      if(!(price>0))return;
      (oracleSamples[u.name] ||= []).push({price,time:receivedAt,source:'metaAndAssetCtxs/receipt-time'});
      oracleSamples[u.name]=oracleSamples[u.name].filter(x=>receivedAt-x.time<7200000);
    });
    const a=current();
    // Keep boundary evidence through restart/export, only for held coins and funding windows.
    const boundary=receivedAt%3600000;
    if(boundary>3590000 || boundary<1000){
      a.oracleEvidence ||= [];
      for(const p of a.positions.filter(p=>p.remaining>0)){
        const sample=oracleSamples[p.coin]?.at(-1);
        if(sample)a.oracleEvidence.push({coin:p.coin,...sample});
      }
    }
  }
  async function scan() {
    if(busy)return;
    if(!lease()){error('다른 탭에서 기록 중입니다. 이 탭에서는 탐색을 시작할 수 없습니다.');return;}
    const a=current();
    try {settingsValid(configured());if(!same(a.settings,configured()))throw Error('계좌와 설정이 다릅니다. 설정으로 새 모의 계좌를 만든 뒤 탐색하세요.');}
    catch(e){error(e.message);return;}
    if(storageFault){error('저장 실패를 먼저 해결하고 원자료를 내보내세요.');return;}
    if(DEMO){demoScan();return;}
    busy=true; $('scan').disabled=true; error(''); candidates=[]; scanRows=[];
    const writable=()=>{if(externallyChanged||storageFault||current()!==a)throw Error('기록 상태가 변경되어 탐색을 중단했습니다.');};
    const asOf=Date.now(); scanId='scan-'+asOf; $('cutoff').textContent=time(asOf); $('progress').style.width='0';
    const run={id:scanId,asOf,startedAt:asOf,settings:{...a.settings},rows:scanRows,errors:[],finishedAt:null};
    a.scans ||= []; a.scans.push(run); save();
    try {
      $('status').textContent='공개 종목 정보와 완료봉을 받는 중…';
      const [meta,contexts]=await post({type:'metaAndAssetCtxs'});writable();observeOracles(meta,contexts,Date.now());
      const universe=meta.universe.map((u,i)=>({...u,n:u.name,sz:u.szDecimals,ml:u.maxLeverage,f:+contexts[i]?.funding,v:+contexts[i]?.dayNtlVlm}))
        .filter(u=>!u.isDelisted && u.v>=a.settings.minVolume).sort((x,y)=>y.v-x.v);
      const btc=await getFrames('BTC',asOf); let done=0; const queue=universe.slice();
      async function worker() {
        while(queue.length) {
          const u=queue.shift();
          try {
            const frames=u.name==='BTC'?btc:await getFrames(u.name,asOf);
            writable();
            const signal=C.evaluate(u,frames,btc['1d'],asOf);
            const row={coin:u.name,status:signal?'evaluated':'mixed',signal};scanRows.push(row);
            if(signal?.score===6) candidates.push({signal,plan:null});
          } catch(e) {writable();const item={coin:u.name,error:e.message};run.errors.push(item);scanRows.push({...item,status:'data_error'});}
          done++; $('progress').style.width=(done/Math.max(1,universe.length)*100)+'%'; $('status').textContent=`완료봉 분석 ${done}/${universe.length} · 데이터 오류 ${run.errors.length}`;
          if(done%10===0)save(); await pause(100);
        }
      }
      await Promise.all([worker(),worker()]);
      // Candle analysis can take minutes. Refresh live funding independently from candle cutoff.
      const [freshMeta,freshCtx]=await post({type:'metaAndAssetCtxs'}), fundingAt=Date.now();
      writable();
      observeOracles(freshMeta,freshCtx,fundingAt);
      for(const c of candidates) {
        try {
          const ix=freshMeta.universe.findIndex(u=>u.name===c.signal.coin);
          if(ix<0 || freshMeta.universe[ix].isDelisted)throw Error('종목이 상장폐지되었거나 메타데이터에서 누락됨');
          const f=+freshCtx[ix].funding;
          if(!Number.isFinite(f))throw Error('최신 펀딩 누락');
          c.signal.funding=f;c.signal.fundingObservedAt=fundingAt;
          const gate=c.signal.criteria.find(k=>k.name==='현재 펀딩');gate.value=f;gate.pass=c.signal.side==='L'?f<1e-4:f>-2e-5;
          c.signal.score=c.signal.criteria.filter(k=>k.pass).length;
          const book=await getBook(c.signal.coin); writable();c.plan=C.buildPlan(c.signal,book,a.settings,Date.now());
          c.record=P.register(a,c.plan,Date.now());c.plan=c.record.plan;
        }
        catch(e){c.error=e.message;run.errors.push({coin:c.signal.coin,error:e.message});}
      }
      run.finishedAt=Date.now();run.plans=candidates.map(c=>({coin:c.signal.coin,plan:c.plan,error:c.error,recordId:c.record?.id}));
      $('status').textContent=`탐색 완료 · 기준 ${time(asOf)} · 6/6 ${candidates.length} · 데이터 오류 ${run.errors.length} · 모든 통과 신호를 기록했습니다.`;
      save(); render(); renderCandidates();
    }catch(e){run.errors.push({error:e.message});run.finishedAt=Date.now();save();error('탐색 실패: '+e.message);}
    finally{busy=false;$('scan').disabled=false;}
  }
  function hasExposure(a) {return a.positions.some(p=>p.remaining>0) || a.signals.some(s=>['waiting','entry_pending'].includes(s.status));}
  function stop(reason) {
    if(running && hasExposure(current())) P.markGap(current(),reason,Date.now());
    running=false;epoch++;save();render();
  }
  async function toggleMonitor() {
    if(running){stop('사용자가 관찰 중지');return;}
    if(storageFault || !lease()){error('저장소 오류 또는 다른 탭 관찰 때문에 시작할 수 없습니다.');return;}
    if(document.hidden){error('이 탭이 보이는 상태에서 시작하세요.');return;}
    running=true;lastPoll=0;lastContext=0;lastFundingQuery=0;error('');render();await poll();
  }
  async function funding(a,now,active) {
    const due=Object.entries(a.unresolvedFunding||{});
    const coins=new Set(due.map(([key,v])=>v.coin||key.split('|')[0]));
    for(const coin of coins) {
      const hours=due.filter(([key,v])=>(v.coin||key.split('|')[0])===coin).map(([key,v])=>+v.time||+key.split('|')[1]).filter(Number.isFinite);
      if(!hours.length) continue;
      let start=Math.min(...hours), pages=0;
      while(start<=now && pages++<20) {
        const rows=await post({type:'fundingHistory',coin,startTime:start,endTime:now});
        if(!active())return;
        if(!Array.isArray(rows))throw Error('펀딩 응답 형식 오류');
        for(const row of rows) {
          const t=+row.time;
          const oracle=[...(oracleSamples[coin]||[]),...(a.oracleEvidence||[]).filter(x=>x.coin===coin)].filter(x=>x.time<=t && t-x.time<=5000).sort((x,y)=>x.time-y.time).at(-1)||null;
          P.applyFunding(a,{...row,coin,time:t,fundingRate:+row.fundingRate},oracle,now);
        }
        if(rows.length<500)break;
        const last=Math.max(...rows.map(x=>+x.time));if(last<start)break;start=last+1;
      }
    }
  }
  async function poll() {
    if(!running || polling || DEMO)return;
    if(document.hidden){stop('탭이 숨겨져 관찰 중단');return;}
    if(!lease()){running=false;error('다른 탭이 관찰 권한을 갖고 있어 중지했습니다.');render();return;}
    const a=current();polling=true;
    const pollEpoch=epoch,active=()=>running&&!storageFault&&!externallyChanged&&current()===a&&epoch===pollEpoch&&!document.hidden;
    try {
      const now=Date.now();
      if(lastPoll && now-lastPoll>15000 && hasExposure(a))P.markGap(a,'브라우저 관찰 주기 15초 초과',now);
      lastPoll=now;
      // Oracle samples are denser around the actual UTC funding boundary.
      const second=now%3600000, contextPeriod=(second<10000||second>3590000)?1000:5000;
      if(now-lastContext>=contextPeriod){const [m,c]=await post({type:'metaAndAssetCtxs'});if(!active())return;observeOracles(m,c,Date.now());lastContext=Date.now();}
      const coins=[...new Set(a.signals.filter(s=>['waiting','entry_pending','open','partial'].includes(s.status)).map(s=>s.plan.coin))];
      await Promise.all(coins.map(async coin=>{
        try {const book=await getBook(coin);if(active())P.onBook(a,book,Date.now());}
        catch(e){if(!active())return;recentErrors.push(coin+': '+e.message); if(hasExposure(a))P.markGap(a,'호가 수집 실패: '+coin,Date.now());}
      }));
      if(!active())return;
      P.summary(a,Date.now());
      if(now-lastFundingQuery>30000){await funding(a,Date.now(),active);if(!active())return;lastFundingQuery=Date.now();}
      save();render();
    }catch(e){if(!active())return;recentErrors.push(e.message);if(hasExposure(a))P.markGap(a,'공개 데이터 수집 실패',Date.now());save();render();}
    finally{polling=false;}
  }
  function render() {
    const a=current();if(!a)return;
    const s=P.summary(a,Date.now());
    const metrics=[['계산된 순손익',money(s.net)+' USDC'],['청산 완료',String(s.closed)+'회'],['누적 수수료',number(s.fees)],['펀딩 계산액',money(s.funding)],['모의 평가자산',number(s.equity)],['미실현 손익',money(s.unrealized)],['관측 최대 낙폭',number(100*s.drawdown,2)+'%'],['수수료·슬립 2배',money(s.stressNet)]];
    $('metrics').innerHTML=metrics.map(([l,v])=>`<div class="metric"><small>${esc(l)}</small><b>${esc(v)}</b></div>`).join('');
    const pending=Object.keys(a.unresolvedFunding||{}).length;
    const incomplete=a.quality?.incomplete || s.quality?.incomplete;
    $('quality').textContent=incomplete?'관측 불완전':pending?'펀딩 미확정':s.quality.pending?'표본 부족':'추가 검증 필요';
    $('quality').className='badge '+(incomplete||pending?'warn':'');
    $('accountInfo').textContent=`계좌 ${a.id} · 시작 ${time(a.createdAt)} · 기준 ${a.settings.capital} USDC · 신호 ${a.signals.length}개 · 순이익 청산 비율 ${s.closed?((s.winRate||0)*100).toFixed(1)+'%':'—'} · 총 명목 ${Number(s.grossExposure||0).toFixed(2)} USDC`;
    const notes=[];if(pending)notes.push(`미확정 펀딩 ${pending}건: 표시 손익에서 아직 빠져 있습니다.`);
    if(incomplete)notes.push('관측 공백이 있어 전체 경로의 성과로 사용할 수 없습니다. '+(a.quality?.reasons||[]).map(x=>typeof x==='string'?x:JSON.stringify(x)).slice(-2).join(' / '));
    if(s.quality?.staleValuations?.length)notes.push('오래되거나 충분하지 않은 평가 호가: '+s.quality.staleValuations.join(', '));
    if(s.quality?.missingDepthValuations?.length)notes.push('청산 호가 깊이 부족으로 평가 보류: '+s.quality.missingDepthValuations.join(', '));
    if(a.fundingRows && Object.keys(a.fundingRows).length)notes.push('펀딩은 확정 시간별 요율 × 정시 직전 oracle 스냅샷 근사치입니다.');
    if(!running)notes.push('현재 관찰 중지 상태입니다.');
    if(recentErrors.length)notes.push('최근 오류: '+recentErrors.slice(-2).join(' / '));
    $('paperStatus').textContent=notes.join(' ');
    $('monitor').textContent=running?'모의 관찰 중지':'모의 관찰 시작';
    $('accounts').innerHTML=data.accounts.map(x=>`<option value="${esc(x.id)}" ${x.id===a.id?'selected':''}>${esc(x.id)} · ${x.settings.capital} USDC</option>`).join('');
    const names={waiting:'되돌림 대기',entry_pending:'진입 지연 대기',open:'보유',partial:'1차 청산',closed:'청산 완료',blocked:'위험/자료 제한',cancelled:'진입 취소',expired:'만료',rejected:'계획 부적합'};
    $('ledger').innerHTML=a.signals.length?`<table><thead><tr><th>신호 / 등록 UTC</th><th>방향</th><th>상태</th><th>실현 순손익</th></tr></thead><tbody>${a.signals.slice().reverse().map(r=>{
      const p=a.positions.find(p=>p.signalId===r.id);const net=p?(p.gross||0)-(p.fees||0)+(p.funding||0):null;
      return `<tr><td>${esc(r.plan.coin)}<br><small>${esc(time(r.createdAt))}</small></td><td class="${esc(r.plan.side)}">${r.plan.side==='L'?'롱':'숏'}</td><td>${esc(names[r.status]||r.status)}${r.reason?'<br><small>'+esc(r.reason)+'</small>':''}</td><td>${net===null?'—':money(net)}</td></tr>`;
    }).join('')}</tbody></table>`:'<p class="muted">통과 신호가 아직 없습니다. 탐색 결과의 6/6 신호는 부적합·만료·위험 제한 결과까지 자동 기록됩니다.</p>';
    save();
    if(candidates.length)renderCandidates();
  }
  function renderCandidates() {
    $('results').innerHTML=candidates.length?candidates.map((c,i)=>{
      const s=c.plan?.signal||c.signal,p=c.plan;const record=aSignal(c.record?.id);const f=x=>Number.isFinite(x)?C.priceString(x,s.szDecimals):'—';
      const lv=p? [['진입 기준',p.entry],['손절',p.stop],['1차 익절',p.tp1],['2차 익절',p.tp2]]:[];
      const reasons=p?.reasons||[];
      return `<article class="ticket"><div class="head"><h3>${esc(s.coin)} <span class="${s.side}">${s.side==='L'?'롱':'숏'}</span></h3><span class="badge">${s.score}/6 조건 일치</span></div><div class="criteria">${s.criteria.map(k=>`<span>${k.pass?'✓':'×'} ${esc(k.name)}</span>`).join('')}</div><div class="state">신호 기준 ${esc(time(p?.signal?.asOf||s.asOf))}<br>호가 ${esc(time(p?.book?.time))} · 만료 ${esc(time(p?.expiresAt))} · ${esc(record?.status||c.error||'기록 대기')}</div><table class="levels">${lv.map(([n,x])=>`<tr><td>${n}</td><td>${f(x)}</td></tr>`).join('')}</table>${p?.valid?`<div class="grid"><div class="metric"><small>수량 / 분할</small><b>${esc(p.qty)}</b><small>${esc(p.half)} + ${esc(p.rest)}</small></div><div class="metric"><small>명목금액</small><b>${p.notional.toFixed(2)}</b></div><div class="metric"><small>비용 포함 예상 손절</small><b>−${p.estimatedLoss.toFixed(3)}</b></div></div>`:''}${reasons.length?`<p class="warn">${reasons.map(esc).join(' · ')}</p>`:''}${record?.reason?`<p class="warn">${esc(record.reason)}</p>`:''}${c.error?`<p class="warn">${esc(c.error)}</p>`:''}<button class="copy" data-index="${i}" ${p?.valid&&Date.now()<p.expiresAt?'':'disabled'}>기록된 모의 계획 복사</button></article>`;
    }).join(''):'<div class="empty">6/6 통과 종목이 없습니다. 데이터 오류 내역도 JSON에 보존합니다.</div>';
    const near=scanRows.filter(x=>x.signal?.score===5);
    $('near').innerHTML=near.length?`<details><summary>5/6 관찰 후보 ${near.length}개</summary><ul>${near.map(x=>`<li>${esc(x.coin)} · 부족 조건 ${x.signal.criteria.filter(c=>!c.pass).map(c=>esc(c.name)).join(', ')}</li>`).join('')}</ul></details>`:'';
  }
  function aSignal(id){return current().signals.find(s=>s.id===id);}
  function download(name,body,type) {
    const url=URL.createObjectURL(new Blob([body],{type})), link=document.createElement('a');
    link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportData(csv=false) {
    const stamp=new Date().toISOString().replace(/[:.]/g,'-');
    if(!csv){download('hl-v2-'+stamp+'.json',JSON.stringify({exportedAt:Date.now(),version:C.VERSION,oracleTimestampPolicy:'receipt-time approximation; preceding <=5s; not exchange-certified',...(storageFault&&recoveryRaw?{recoveryRaw}:{}),...data},null,2),'application/json');return;}
    const cell=x=>'"'+String(x??'').replace(/"/g,'""')+'"';
    const rows=[['account','id','coin','side','createdAtUTC','status','entry','stop','tp1','tp2','qty','gross','fees','funding','realizedNet','incomplete','pendingFunding']];
    for(const a of data.accounts)for(const r of a.signals){const p=a.positions.find(p=>p.signalId===r.id);rows.push([a.id,r.id,r.plan.coin,r.plan.side,time(r.createdAt),r.status,r.plan.entry,r.plan.stop,r.plan.tp1,r.plan.tp2,r.plan.qty,p?.gross,p?.fees,p?.funding,p?(p.gross||0)-(p.fees||0)+(p.funding||0):'',a.quality?.incomplete,Object.keys(a.unresolvedFunding||{}).length]);}
    download('hl-v2-signals-'+stamp+'.csv','\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  }
  function demoScan() {
    const a=current(),now=Date.now();candidates=[];scanRows=[];
    for(const [coin,side] of [['DEMO-L','L'],['DEMO-S','S']]) {
      const signal={coin,side,score:6,criteria:['일봉','상대강도/4h','과열','펀딩','1시간','15분'].map(name=>({name,pass:true,value:'합성'})),asOf:now,closedAt:Math.floor(now/9e5)*9e5,q20:100,o20:side==='L'?99.8:100.2,atr1h:.5,szDecimals:2,maxLeverage:10,funding:.00001};
      const book={coin,time:now,receivedAt:now,bids:[{px:99.99,sz:100}],asks:[{px:100.01,sz:100}]};
      const plan=C.buildPlan(signal,book,a.settings,now),record=P.register(a,plan,now);candidates.push({signal,plan,record});scanRows.push({coin,signal});
    }
    $('cutoff').textContent='합성 예제';$('status').textContent='데모: 합성 롱·숏 계획을 기록했습니다.';render();renderCandidates();
  }
  try {
    if(!DEMO){const saved=localStorage.getItem(STORE);recoveryRaw=saved;if(saved){
      const parsed=JSON.parse(saved);
      if(parsed.schema!==1 || !Array.isArray(parsed.accounts) || !parsed.accounts.length || parsed.accounts.some(a=>!a || typeof a.id!=='string'||!a.settings||!['signals','positions','fills','events'].every(k=>Array.isArray(a[k]))||!a.quality||!a.books||!Number.isFinite(a.cash)||!Number.isFinite(a.initial)))throw Error('저장된 계좌 형식을 확인할 수 없습니다.');
      data=parsed;
    }}
    if(!data.accounts.length){const a=P.createAccount({...C.DEFAULTS},Date.now());a.scans=[];data.accounts.push(a);data.active=a.id;}
    if(!current())data.active=data.accounts.at(-1).id;
    loadSettings(current().settings);
    for(const sample of current().oracleEvidence||[])(oracleSamples[sample.coin] ||= []).push(sample);
    if(!DEMO && lease()) {for(const a of data.accounts) if(hasExposure(a))P.markGap(a,'페이지 재시작: 중단 구간 미관측',Date.now());save();}
  }catch(e){storageFault=true;error('기존 기록을 읽을 수 없어 덮어쓰기를 막았습니다: '+e.message);if(!data.accounts?.length){const a=P.createAccount({...C.DEFAULTS},Date.now());data={schema:1,active:a.id,accounts:[a]};}}
  $('scan').addEventListener('click',scan);$('monitor').addEventListener('click',toggleMonitor);$('newAccount').addEventListener('click',newAccount);
  $('export').addEventListener('click',()=>exportData());$('csv').addEventListener('click',()=>exportData(true));
  $('accounts').addEventListener('change',()=>{if(running||busy){$('accounts').value=data.active;error('탐색 완료·관찰 중지 후 계좌를 선택하세요.');return;}if(!lease())return;epoch++;data.active=$('accounts').value;loadSettings(current().settings);candidates=[];save();render();renderCandidates();});
  document.addEventListener('click',async e=>{const b=e.target.closest('button.copy');if(!b)return;const p=candidates[+b.dataset.index]?.plan;if(!p?.valid)return;
    if(Date.now()>p.expiresAt){b.textContent='만료된 계획';return;}
    const text=`모의 연구 계획 / ${p.coin} ${p.side==='L'?'롱':'숏'}\n진입 ${C.priceString(p.entry,p.szDecimals)} / 손절 ${C.priceString(p.stop,p.szDecimals)}\nTP1 ${C.priceString(p.tp1,p.szDecimals)} (${p.half}) / TP2 ${C.priceString(p.tp2,p.szDecimals)} (${p.rest})\n수량 ${p.qty} / 예상 손절비용 ${p.estimatedLoss.toFixed(3)} USDC\n신호 ${time(p.signal.asOf)} / 만료 ${time(p.expiresAt)}\n실제 주문 아님. 현재 호가를 다시 확인해야 합니다.`;
    try{await navigator.clipboard.writeText(text);b.textContent='복사됨';}catch(e){error('클립보드 권한이 없습니다. JSON 내보내기를 사용하세요.');}
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden && running)stop('탭 숨김으로 관찰 중지');});
  window.addEventListener('pagehide',()=>{if(running)stop('페이지 종료');if(!DEMO){try{const l=JSON.parse(localStorage.getItem(LEASE)||'null');if(l?.owner===owner)localStorage.removeItem(LEASE);}catch(e){}}});
  window.addEventListener('storage',e=>{if(!DEMO && e.key===STORE){externallyChanged=true;running=false;epoch++;error('다른 탭에서 기록이 변경되었습니다. 덮어쓰기를 막았습니다. 이 탭을 새로고침하세요.');$('scan').disabled=true;$('monitor').disabled=true;$('newAccount').disabled=true;}});
  setInterval(()=>{
    if(!running)return;
    if(DEMO){const now=Date.now();demoStep++;for(const c of candidates){const px=100+(c.signal.side==='L'?1:-1)*(demoStep<3?-.02:(demoStep-2)*.2);P.onBook(current(),{coin:c.signal.coin,time:now,receivedAt:now,bids:[{px:px-.01,sz:100}],asks:[{px:px+.01,sz:100}]},now);}render();return;}
    const a=current(),pending=a.signals.some(s=>s.status==='entry_pending') || a.positions.some(p=>p.exitPending);
    if(Date.now()-lastPoll> (pending?300:3000))poll();
  },300);
  if(DEMO){$('demo').classList.add('visible');demoScan();}
  render();
})();
