/* v6 forward-ledger view. Public data and hypothetical fills only. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id),controller=window.HLForwardController;
  const demo=!!new URLSearchParams(location.search).get('demo');
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const money=(x,signed=false,digits=3)=>finite(x)?`${signed&&x>0?'+':''}${x.toFixed(digits)} USDC`:'미확정';
  const count=x=>finite(x)?`${x}건`:Array.isArray(x)?`${x.length}건`:'미확정';
  const set=(id,text)=>{const node=$(id);if(node)node.textContent=text;};
  const labels={running:'관찰 중',paused:'일시정지',idle:'시작 전',starting:'준비 중',error:'관찰 오류',pending:'진입 대기',waiting:'진입 대기',entry_pending:'진입 지연 중',open:'보유 중',partial:'일부 청산',closed:'종료',expired:'만료',cancelled:'취소',rejected:'제외',blocked:'보류',skipped:'건너뜀',unfilled:'미체결',observation_gap:'관찰 공백',funding_unknown:'펀딩 미확정',observer_paused:'관찰 정지 중',no_selection:'관망',capital_busy:'기존 추천·포지션에 자금 사용 중',entry_expired_or_stale:'진입 시간 만료 또는 오래된 시세',insufficient_capital_or_minimum:'사용 가능 자금·최소 주문금액 부족',entry_window_expired:'진입 대기시간 만료',exit_depth_or_minimum:'청산 호가 깊이·최소 주문금액 부족',stop_or_target_before_entry:'진입 전 손절·익절 기준 도달',entry_risk_or_capital_limit:'진입 위험·자금 한도 초과',stop:'손절',tp1:'1차 익절',tp2:'2차 익절',time:'최대 보유시간 청산'};
  labels.manual_same_side_cooldown='직접 기록한 같은 방향 손절로 진입 보류';labels.manual_risk_unavailable='손절 기록을 확인하지 못해 진입 보류';
  const reasonLabel=x=>String(x).split('; ').map(part=>labels[part]||part).join('; ');
  const quality={observed:'관측된 모의 체결과 비용 기준입니다. 연속 관찰 종료 건수는 수익성 검증 완료를 뜻하지 않습니다.',estimated_funding:'펀딩 추정 포함 · 순손익은 잠정값입니다. 실제 계정 펀딩 정산과 차이가 날 수 있습니다.',unresolved:'미확정 펀딩이 남아 있습니다. 표시 금액은 알려진 비용만 반영한 관측 부분값이며 최종 순손익이 아닙니다.',gap:'관찰 공백이 있어 최종 순손익을 확정할 수 없습니다. 표시 금액은 관측 부분값입니다.'};
  let actionPending=false,localError='';

  function renderEpisodes(episodes){
    const target=$('forwardEpisodes');if(!target)return;
    if(!Array.isArray(episodes)||!episodes.length){target.innerHTML='<p class="muted">아직 연결한 추천이 없습니다.</p>';return;}
    target.innerHTML=episodes.slice().sort((a,b)=>(b.openedAt??b.createdAt??0)-(a.openedAt??a.createdAt??0)).slice(0,10).map(e=>{
      const status=labels[e.status]||e.status||'미확정',side=e.side==='L'?'롱':e.side==='S'?'숏':'';
      const at=e.closedAt??e.openedAt??e.createdAt,time=finite(at)?new Date(at).toISOString().replace('T',' ').replace('.000Z',' UTC'):'시각 미확정';
      const fundingStatus=e.fundingStatus??(e.fundingUncertain?'미확정':'추정 여부 원장 확인');
      const price=x=>finite(x)?String(Number(x.toPrecision(7))):'미체결';
      const fills=finite(e.plannedQty)?`<p class="muted">모의 계획 수량 ${esc(e.plannedQty)} · 체결 ${esc(e.filledQty??0)} · 잔여 ${esc(e.remaining??0)}<br>모의 진입 ${esc(price(e.entryPx))} · 평균 청산 ${esc(price(e.exitPx))}</p>`:'';
      return `<article class="episode"><div class="top"><b>${esc(e.symbol??e.coin??'관망')} ${side}</b><span>${esc(status)}</span></div><time>${esc(time)}</time>${e.reason?`<p class="muted">${esc(reasonLabel(e.reason))}</p>`:''}${fills}<p>관측 실현 순손익 ${esc(money(e.net,true))}${e.netStatus==='observed'?' · 관측':' · 잠정/부분값'}</p><p class="muted">수수료 ${esc(money(e.fees))} · 펀딩 ${esc(money(e.funding,true))}<br>펀딩 상태: ${esc(fundingStatus)}</p></article>`;
    }).join('');
  }

  function renderComparison(comparison){
    const target=$('comparisonPairs');if(!target)return;
    const pairs=comparison?.pairs;
    set('comparisonStatus',Array.isArray(pairs)?`같은 추천 ${pairs.length}건 · 두 조건의 수량·체결 여부·종료 시각은 다를 수 있습니다. 비용·펀딩·공백도 각각 기록합니다.`:'관찰을 시작한 뒤 새 추천부터 비교합니다. 이전 추천은 소급 체결하지 않습니다.');
    if(!Array.isArray(pairs)||!pairs.length){target.innerHTML='<p class="muted">비교할 추천이 아직 없습니다.</p>';return;}
    const price=x=>finite(x)?String(Number(x.toPrecision(7))):'미확정';
    const result=e=>!e?'미확정':`${money(e.net,true)}${finite(e.netR)?` / ${e.netR>0?'+':''}${e.netR.toFixed(2)}R`:''}${e.netStatus==='observed'?' · 관측':' · 잠정/부분값'}`;
    target.innerHTML=pairs.slice().sort((a,b)=>(b.createdAt??0)-(a.createdAt??0)).slice(0,10).map(p=>{
      const a=p.baseline,b=p.candidate,time=finite(p.createdAt)?new Date(p.createdAt).toISOString().replace('T',' ').replace('.000Z',' UTC'):'시각 미확정';
      const row=(label,fn)=>`<tr><th scope="row">${label}</th><td>${esc(fn(a))}</td><td>${esc(fn(b))}</td></tr>`;
      return `<article class="episode"><b>${esc(p.coin??'종목 미확정')} ${p.side==='L'?'롱':p.side==='S'?'숏':''}</b><br><time>${esc(time)}</time><table class="paired-table"><caption class="muted">동일 추천의 조건별 모의 관측</caption><thead><tr><th scope="col">조건</th><th scope="col">현행<br>0.75 ATR · 8h</th><th scope="col">후보<br>1.5 ATR · 24h</th></tr></thead><tbody>${row('상태',e=>labels[e?.status]||e?.status||'미확정')}${row('진입 기준',e=>price(e?.entry))}${row('손절',e=>price(e?.stop))}${row('1차 / 2차',e=>`${price(e?.tp1)} / ${price(e?.tp2)}`)}${row('계획 수량',e=>price(e?.qty))}${row('실현 순손익',result)}${row('수수료',e=>money(e?.fees))}${row('펀딩',e=>money(e?.funding,true))}${row('기록 사유',e=>e?.reason?reasonLabel(e.reason):'—')}</tbody></table></article>`;
    }).join('');
  }

  function render(snapshot){
    const s=snapshot&&typeof snapshot==='object'?snapshot:{},running=s.running===true||s.status==='running';
    const available=!!controller&&!demo,ready=s.ready!==false;
    set('forwardBadge',demo?'합성 예제':labels[s.status]||(running?'관찰 중':'일시정지'));
    if($('forwardStart')){$('forwardStart').disabled=!available||running||actionPending;$('forwardStart').textContent=actionPending?'준비 중…':s.status==='paused'?'모의 관찰 재개':'모의 관찰 시작';}
    if($('forwardPause'))$('forwardPause').disabled=!available||!running||actionPending;
    let status=demo?'합성 예제는 실제 모의 원장에 연결하지 않습니다.':running?'화면이 보이는 동안 5초 간격으로 관찰합니다. 탐색하면 이후의 1순위를 연결합니다.':ready?'관찰 시작 후 탐색하세요. 정지 중 추천은 체결 없이 기록하며 나중에 소급 체결하지 않습니다.':'저장된 원장을 준비하고 있습니다.';
    const error=localError||s.error;if(error)status+='\n'+String(error);
    set('forwardStatus',status);
    set('forwardEquity',money(s.equity,false,2));set('forwardRealized',money(s.realizedNet,true));set('forwardUnrealized',money(s.unrealizedNet,true));
    set('forwardFees',money(s.fees));set('forwardFunding',money(s.funding,true));
    set('forwardVerified',count(s.verifiedClosedCount));set('forwardProvisional',count(s.provisionalClosedCount));
    set('forwardFundingEstimated',count(s.fundingEstimatedCount));set('forwardFundingUncertain',count(s.fundingUncertain));set('forwardGaps',count(s.gapCount??s.gaps));
    set('forwardStorage',demo?'합성 예제 · 저장 안 함':s.storageStatus||'저장 상태 미확정');
    set('forwardQuality',quality[s.netStatus]||'펀딩 추정·미확정 금액과 관찰 공백은 최종 손익의 한계로 따로 표시합니다.');
    renderEpisodes(s.episodes);
    renderComparison(s.comparison);
  }
  function refresh(){
    if(demo){render({status:'idle',ready:true});return;}
    try{render(typeof controller?.snapshot==='function'?controller.snapshot():{});}
    catch(e){localError='관찰 상태를 읽지 못했습니다. '+e.message;set('forwardStatus',localError);}
  }
  async function act(method){
    if(actionPending||demo||typeof controller?.[method]!=='function')return;
    actionPending=true;localError='';refresh();
    try{await controller[method]();}catch(e){localError='관찰 상태 변경 실패: '+e.message;}
    finally{actionPending=false;refresh();}
  }
  $('forwardStart')?.addEventListener('click',()=>act('start'));
  $('forwardPause')?.addEventListener('click',()=>act('pause'));
  if(typeof window.addEventListener==='function')window.addEventListener('hl:scan-completed',event=>{
    if(demo||!event.detail||typeof controller?.attachScan!=='function')return;
    // The controller snapshots the full original record; no candidate or plan is rebuilt here.
    Promise.resolve().then(()=>controller.attachScan(event.detail)).then(refresh).catch(e=>{localError='추천 원장 연결 실패: '+e.message;refresh();});
  });
  if(!demo&&typeof controller?.subscribe==='function')controller.subscribe(render);
  if(!demo&&typeof controller?.init==='function')Promise.resolve(controller.init()).then(refresh).catch(e=>{localError='저장된 원장 확인 실패: '+e.message;refresh();});
  if(!controller)localError='모의 관찰 기능을 불러오지 못했습니다. 페이지 파일을 확인하세요.';
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
  // Snapshot rendering only. The controller owns public API polling and gap accounting.
  setInterval(()=>{if(!document.hidden)refresh();},5000);
  refresh();
})();
