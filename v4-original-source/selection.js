/* A transparent screening order, not an estimated win probability. Public data only. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.HLSelection = factory(root.HLCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';
  const POLICY = Object.freeze({version:'entry-proximity-v1',maxSpreadBps:10,maxDistanceAtr:0.25,maxBookAgeMs:2500,maxFundingAgeMs:15000});
  const finitePositive = n => Number.isFinite(n) && n > 0;
  function inspect(candidate, now) {
    const reasons=[],p=candidate && candidate.plan,s=p?.signal || candidate?.signal;
    if(candidate?.error) reasons.push('자료 조회 오류');
    if(!p?.valid) reasons.push('가격·수량·위험 계획 부적합');
    if(!s || s.score!==6 || (Array.isArray(s.criteria) && s.criteria.some(k=>!k.pass))) reasons.push('6개 조건을 모두 충족하지 않음');
    if(!p || !s) return {candidate,reasons};
    if(!Number.isFinite(now) || !Number.isFinite(p.expiresAt) || now>=p.expiresAt) reasons.push('신호 만료');
    if(!Number.isFinite(s.asOf) || s.asOf>now+1000) reasons.push('신호 시각 오류');
    if(s.closedTimes&&!C.signalIsCurrent(s,now)) reasons.push('완료봉이 갱신되어 재탐색 필요');
    if(s.fundingObservedAt!==undefined && (!Number.isFinite(s.fundingObservedAt) || now-s.fundingObservedAt>POLICY.maxFundingAgeMs || s.fundingObservedAt>now+1000)) reasons.push('펀딩 관측값 만료');
    const b=p.book;
    if(!C.freshBook(b,now,POLICY.maxBookAgeMs)) reasons.push('최신 호가 확인 필요');
    if(b?.coin!==p.coin || s.coin!==p.coin || s.side!==p.side) reasons.push('종목·방향 불일치');
    const bid=b?.bids?.[0]?.px,ask=b?.asks?.[0]?.px;
    if(!finitePositive(bid) || !finitePositive(ask) || bid>=ask) reasons.push('호가·스프레드 오류');
    const d=p.side==='L'?1:p.side==='S'?-1:0;
    if(!d || ![p.entry,p.stop,p.tp1,p.tp2,p.qty,p.estimatedLoss,s.atr1h].every(finitePositive) || !(d*(p.entry-p.stop)>0 && d*(p.tp1-p.entry)>0 && d*(p.tp2-p.tp1)>0)) reasons.push('가격 구조 또는 수량 오류');
    if(reasons.length) return {candidate,reasons};
    const spreadBps=(ask-bid)/((ask+bid)/2)*10000;
    const executable=d===1?ask:bid,exitPx=d===1?bid:ask;
    const distanceAtr=Math.abs(executable-p.entry)/s.atr1h;
    const ready=d*(executable-p.entry)<=0;
    if(spreadBps>POLICY.maxSpreadBps+1e-9) reasons.push('스프레드 10bp 초과');
    if(distanceAtr>POLICY.maxDistanceAtr+1e-9) reasons.push('진입 기준에서 0.25 ATR 초과 이격');
    if(d*(exitPx-p.stop)<=0) reasons.push('이미 손절 수준에 도달');
    if(d*(exitPx-p.tp1)>=0) reasons.push('진입 전 1차 익절 수준을 지나감');
    const volume24h=finitePositive(candidate.volume24h)?candidate.volume24h:0;
    const selection={policyVersion:POLICY.version,distanceAtr,spreadBps,ready,volume24h,
      reason:ready?'6개 조건 충족 · 진입 기준 도달':'6개 조건 충족 · 진입 기준 근처에서 대기',
      order:'진입 기준과의 거리 → 스프레드 → 24시간 거래대금 → 종목명'};
    // Augment rather than edit: the frozen plan/evidence remains unchanged.
    return {candidate:{...candidate,selection},reasons};
  }
  function rankCandidates(candidates,now=Date.now()) {
    if(!Array.isArray(candidates)) throw Error('후보 배열이 필요합니다.');
    const ranked=[],excluded=[];
    for(const candidate of candidates){
      const r=inspect(candidate,now);
      if(r.reasons.length) excluded.push({candidate,reasons:r.reasons});
      else ranked.push(r.candidate);
    }
    ranked.sort((a,b)=>a.selection.distanceAtr-b.selection.distanceAtr || a.selection.spreadBps-b.selection.spreadBps || b.selection.volume24h-a.selection.volume24h || (a.plan.coin<b.plan.coin?-1:a.plan.coin>b.plan.coin?1:0));
    return {selected:ranked[0] || null,ranked,excluded,policy:POLICY};
  }
  return {POLICY,rankCandidates,inspect};
});
