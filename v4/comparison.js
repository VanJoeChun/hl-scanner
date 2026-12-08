/* Paired research shadows. Each recommendation has independent capital, never a portfolio. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./core.js'),require('./paper.js'));
  else root.HLComparison=factory(root.HLCore,root.HLPaper);
})(typeof globalThis!=='undefined'?globalThis:this,function(C,A){
  'use strict';
  const B=A.candidateEngine(),clone=x=>JSON.parse(JSON.stringify(x));
  const PROTOCOL=Object.freeze({id:'hl-forward-v4-paired-001',mode:'paired_shadow',baseline:{stopAtr:.75,holdHours:8},candidate:{stopAtr:1.5,holdHours:24},capitalPerShadow:200,riskPct:.5,maxLeverage:1,ordersEnabled:false,source:'same selected recommendation; unchanged signal/ranking',entry:'same source entry, quote and registration time; independent quantity and fill eligibility',capitalModel:'independent 200 USDC per recommendation; overlapping shadows are NOT a deployable portfolio',stopFormula:'original EMA anchor and 0.1% buffer retained; ATR is minimum distance'});
  const engines={baseline:A,candidate:B};
  function create(now){return {protocol:clone(PROTOCOL),createdAt:now,pairs:[]};}
  function accounts(state){return state.pairs.flatMap(pair=>Object.keys(engines).filter(k=>pair[k]).map(k=>({pair,key:k,engine:engines[k],account:pair[k]})));}
  function register(state,selected,scanId,now){
    const id=A.signalId(selected),old=state.pairs.find(p=>p.id===id);if(old)return old;
    const source=clone(selected),p=source.plan||source;
    const pair={id,scanId,coin:p.coin,side:p.side,createdAt:now,source,baseline:null,candidate:null,baselineError:null,candidateError:null};
    for(const [key,engine] of Object.entries(engines))try{
      const plan=key==='baseline'?p:C.buildPlan(p.signal,p.book,{...p.settings,stopAtr:1.5,holdHours:24},p.book.receivedAt);
      if(!plan.valid)throw Error(plan.reasons.join('; '));
      if(plan.entry!==p.entry)throw Error('paired_entry_mismatch');
      const account=engine.createAccount({},now);engine.register(account,key==='baseline'?source:{...source,plan,comparisonSourceId:id},now);pair[key]=account;
    }catch(e){pair[key+'Error']=e.message;}
    state.pairs.push(pair);return pair;
  }
  function activeCoins(state){return [...new Set(accounts(state).flatMap(({account})=>account.signals.filter(s=>['pending','open','partial'].includes(s.status)).map(s=>s.coin)))];}
  function tick(state,now){for(const x of accounts(state))x.engine.tick(x.account,now);}
  function markGap(state,reason,now,coin=null){for(const x of accounts(state))x.engine.markGap(x.account,reason,now,coin);}
  function observe(state,input,now){for(const x of accounts(state))if(x.pair.coin===input.book.coin&&x.account.signals.some(s=>['pending','open','partial'].includes(s.status)))x.engine.onObservation(x.account,input,now);}
  function applyFunding(state,row,oracle,now){for(const x of accounts(state))if(x.pair.coin===row.coin&&Object.values(x.account.unresolvedFunding).some(f=>f.coin===row.coin&&f.time===Number(row.time)))x.engine.applyFunding(x.account,row,oracle,now);}
  function exportState(state){return {protocol:clone(PROTOCOL),createdAt:state.createdAt,pairs:state.pairs.map(p=>({...clone({...p,baseline:null,candidate:null}),baseline:p.baseline?A.exportAccount(p.baseline):null,candidate:p.candidate?B.exportAccount(p.candidate):null}))};}
  function importState(raw,now){
    if(!raw||JSON.stringify(raw.protocol)!==JSON.stringify(PROTOCOL)||!Number.isSafeInteger(raw.createdAt)||raw.createdAt>now||!Array.isArray(raw.pairs))throw Error('비교 원장 형식·정책 오류');
    const state={protocol:clone(PROTOCOL),createdAt:raw.createdAt,pairs:[]},seen=new Set();
    for(const p of raw.pairs){
      if(typeof p.id!=='string'||seen.has(p.id)||p.id!==A.signalId(p.source)||!Number.isSafeInteger(p.createdAt)||p.createdAt>now)throw Error('비교 추천 ID·시각 오류');
      seen.add(p.id);const pair={...clone(p),baseline:p.baseline?A.importAccount(p.baseline,now):null,candidate:p.candidate?B.importAccount(p.candidate,now):null};
      const sourcePlan=pair.source.plan||pair.source;
      for(const key of Object.keys(engines))if(pair[key]){
        if(pair[key].signals.length!==1||pair[key].signals[0].createdAt!==p.createdAt||pair[key].signals[0].coin!==p.coin||pair[key].signals[0].side!==p.side)throw Error('비교 추천 원장 불일치');
        const expected=key==='baseline'?sourcePlan:C.buildPlan(sourcePlan.signal,sourcePlan.book,{...sourcePlan.settings,stopAtr:1.5,holdHours:24},sourcePlan.book.receivedAt);
        if(JSON.stringify(pair[key].signals[0].plan)!==JSON.stringify(expected))throw Error('비교 계획 원본·규칙 불일치');
      }
      state.pairs.push(pair);
    }
    return state;
  }
  function outcome(pair,key,now){
    const holdHours=key==='baseline'?8:24,stopAtr=key==='baseline'?.75:1.5,account=pair[key];
    if(!account)return {status:'plan_invalid',reason:pair[key+'Error'],net:null,netR:null,netStatus:'unavailable',fees:null,funding:null,holdHours,stopAtr};
    const engine=engines[key],s=engine.summary(account,now),o=s.outcomes[0],signal=account.signals[0],p=account.positions[0];
    return {status:o.status,reason:o.reason||o.reasons.join('; '),net:o.net,netR:o.netR,netStatus:o.netStatus,fees:o.fees,funding:o.funding,fundingStatus:o.fundingStatus,entry:signal.plan.entry,stop:signal.plan.stop,tp1:signal.plan.tp1,tp2:signal.plan.tp2,qty:p?.qty??signal.executionPlan.qty,holdHours,stopAtr,openedAt:p?.openedAt??null,closedAt:p?.closedAt??null,quality:o.reasons};
  }
  function snapshot(state,now){return {protocol:clone(PROTOCOL),mode:PROTOCOL.mode,pairs:state.pairs.map(p=>({id:p.id,scanId:p.scanId,coin:p.coin,side:p.side,createdAt:p.createdAt,baseline:outcome(p,'baseline',now),candidate:outcome(p,'candidate',now)}))};}
  return {PROTOCOL,create,register,accounts,activeCoins,tick,markGap,observe,applyFunding,exportState,importState,snapshot};
});
