/* Exploratory timing veto. Public completed candles only; no probability or order API. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./core.js'),require('./selection.js'));
  else root.HLTiming=factory(root.HLCore,root.HLSelection);
})(typeof globalThis!=='undefined'?globalThis:this,function(C,S){
  'use strict';
  const MINUTE=60000,QUARTER=15*MINUTE;
  const stamp=x=>Number.isSafeInteger(x)&&x>=0;
  const numeric=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x))?Number(x):null;
  function freeze(value){if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const x of Object.values(value))freeze(x);Object.freeze(value);}return value;}
  const POLICY=freeze({id:'hl-v6-timing-001',version:'hl-v6-timing-001',purpose:'post_hoc_exploratory_timing_veto_not_profitability_evidence',minuteBars:31,returnLookbacks:[5,30],momentum:'coin_and_BTC_returns_strictly_align_with_recommendation',confirmation:'last_completed_15m_close_breaks_previous_completed_15m_high_or_low',risk:'current_available_risk_snapshot_required; blocked_side_or_future_until_veto',rank:'ready_first_then_original_distance_spread_volume_name',unknown:'no_selection',baseline:'unchanged_v4_six_gates_and_ranking',stopAtr:.75,holdHours:8,probability:null,ordersEnabled:false});

  // Canonicalize inclusive/exclusive exchange close timestamps without consulting
  // any OHLC value in an unfinished candle. Only the trailing used window matters.
  function completed(rows,ms,count,asOf,label){
    const fail=(reason,kept=[])=>({status:'unknown',asOf:stamp(asOf)?asOf:null,closedAt:kept.at(-1)?.T??null,rows:kept,reasons:[label+'：'+reason]});
    if(!stamp(asOf)||!Array.isArray(rows))return fail('자료 또는 판정 시각 오류');
    const lastStart=Math.floor(asOf/ms)*ms-ms,firstStart=lastStart-(count-1)*ms,map=new Map();
    for(const raw of rows){
      const t=numeric(raw?.t);
      if(!stamp(t)||t%ms!==0)return fail('캔들 시작 시각 오류');
      if(t+ms>asOf||t<firstStart)continue;
      const T=numeric(raw.T);
      if(T!==t+ms-1&&T!==t+ms)return fail('캔들 종료 시각 오류');
      const k={t,T:t+ms-1,o:numeric(raw.o),h:numeric(raw.h),l:numeric(raw.l),c:numeric(raw.c)};
      if(![k.o,k.h,k.l,k.c].every(x=>x!==null&&x>0)||k.h<Math.max(k.o,k.c,k.l)||k.l>Math.min(k.o,k.c,k.h))return fail('캔들 가격 오류');
      if(raw.v!==undefined){k.v=numeric(raw.v);if(k.v===null||k.v<0)return fail('캔들 거래량 오류');}
      if(raw.s!==undefined){if(typeof raw.s!=='string'||!raw.s)return fail('캔들 종목 오류');k.s=raw.s;}
      const old=map.get(t);if(old&&JSON.stringify(old)!==JSON.stringify(k))return fail('서로 다른 중복 캔들');map.set(t,k);
    }
    const out=[...map.values()].sort((a,b)=>a.t-b.t);
    if(out.at(-1)?.t!==lastStart)return fail('최신 완료봉 누락',out);
    if(out.length!==count)return fail(`완료봉 부족 또는 공백 (${out.length}/${count})`,out);
    if(out.some((x,i)=>x.t!==firstStart+i*ms))return fail('완료봉 중간 공백',out);
    return {status:'known',asOf,closedAt:out.at(-1).T,rows:out,reasons:[]};
  }
  function momentum(rows,asOf){
    const x=completed(rows,MINUTE,31,asOf,'1분 시세');
    return freeze({...x,latestClose:x.status==='known'?x.rows.at(-1).c:null,r5:x.status==='known'?x.rows.at(-1).c/x.rows.at(-6).c-1:null,r30:x.status==='known'?x.rows.at(-1).c/x.rows.at(-31).c-1:null});
  }
  function confirmation(rows,side,asOf){
    const x=completed(rows,QUARTER,2,asOf,'15분 확인봉');
    if(!['L','S'].includes(side))return freeze({...x,status:'unknown',pass:false,side,reasons:['추천 방향 오류'],latestClose:null,previousHigh:null,previousLow:null});
    const latest=x.status==='known'?x.rows.at(-1):null,previous=x.status==='known'?x.rows.at(-2):null;
    const pass=!!latest&&(side==='L'?latest.c>previous.h:latest.c<previous.l);
    return freeze({...x,side,pass,latestClose:latest?.c??null,previousHigh:previous?.h??null,previousLow:previous?.l??null,reasons:x.status==='unknown'?x.reasons:pass?[]:[side==='L'?'15분 종가의 직전 봉 고가 돌파 미확인':'15분 종가의 직전 봉 저가 이탈 미확인']});
  }
  function riskState(risk,side,now){
    const unknown=reason=>({status:'unknown',blocked:true,reasons:[reason],blockedSides:[],until:{L:null,S:null},checkedAt:stamp(now)?now:null});
    if(!stamp(now)||!risk||risk.available!==true||!Array.isArray(risk.blockedSides)||!risk.until||typeof risk.until!=='object'||Array.isArray(risk.until))return unknown('현재 위험 기록을 확인하지 못해 진입 보류');
    if(risk.blockedSides.some(s=>!['L','S'].includes(s)))return unknown('위험 기록의 방향 형식 오류');
    const until={};for(const key of ['L','S']){const value=risk.until[key];if(value!==undefined&&value!==null&&(!stamp(value)))return unknown('위험 기록의 해제 시각 오류');until[key]=value??null;}
    const blocked=risk.blockedSides.includes(side)||(until[side]!==null&&until[side]>now);
    return {status:'known',blocked,checkedAt:now,blockedSides:[...new Set(risk.blockedSides)],until,reasons:blocked?[side==='L'?'현재 위험 정책에 따라 롱 진입 보류':'현재 위험 정책에 따라 숏 진입 보류']:[]};
  }
  function assess({coin,side,coinRows,btcRows,quarterRows,asOf,now=asOf,risk}={}){
    const m=momentum(coinRows,asOf),b=momentum(btcRows,asOf),q=confirmation(quarterRows,side,asOf),r=riskState(risk,side,now),reasons=[];
    let unknown=false;
    if(typeof coin!=='string'||!coin||!['L','S'].includes(side)){unknown=true;reasons.push('추천 종목·방향 오류');}
    if(!stamp(asOf)||!stamp(now)||asOf>now||Math.floor(asOf/MINUTE)!==Math.floor(now/MINUTE)){unknown=true;reasons.push('1분 완료봉이 갱신되었거나 판정 시각 오류 · 재탐색 필요');}
    for(const [name,x] of [['종목',m],['BTC',b],['확인봉',q]])if(x.status!=='known'){unknown=true;reasons.push(...x.reasons.map(reason=>name+' '+reason));}
    for(const [name,x,wanted] of [['종목',m,coin],['BTC',b,'BTC'],['확인봉',q,coin]])if(x.rows.some(row=>row.s!==undefined&&row.s!==wanted)){unknown=true;reasons.push(name+' 캔들 종목 불일치');}
    const sign=side==='L'?1:-1;
    if(m.status==='known'&&!(sign*m.r5>0&&sign*m.r30>0))reasons.push(side==='L'?'종목의 5분·30분 상승이 함께 확인되지 않음':'종목의 5분·30분 하락이 함께 확인되지 않음');
    if(b.status==='known'&&!(sign*b.r5>0&&sign*b.r30>0))reasons.push(side==='L'?'BTC의 5분·30분 상승이 함께 확인되지 않음':'BTC의 5분·30분 하락이 함께 확인되지 않음');
    if(q.status==='known'&&!q.pass)reasons.push(...q.reasons);
    if(r.status==='unknown')unknown=true;reasons.push(...r.reasons);
    const status=unknown?'unknown':reasons.length?'blocked':'eligible';
    return freeze({model:POLICY.id,coin,side,asOf:stamp(asOf)?asOf:null,assessedAt:stamp(now)?now:null,status,reasons:[...new Set(reasons)],probability:null,evidence:{coin:m,btc:b,confirmation:q,risk:r}});
  }
  function rank(candidates,now=Date.now(),{risk}={}){
    if(!Array.isArray(candidates))throw Error('후보 배열이 필요합니다.');
    const base=S.rankCandidates(candidates,now),ranked=[],excluded=base.excluded.slice();
    for(const candidate of base.ranked){
      const inspected=S.inspect(candidate,now),p=candidate.plan,t=candidate.timing;
      if(inspected.reasons.length){excluded.push({candidate,reasons:inspected.reasons});continue;}
      if(!t||t.model!==POLICY.id||t.coin!==p.coin||t.side!==p.side||t.asOf!==p.signal.asOf){excluded.push({candidate,reasons:['추천과 연결된 타이밍 원자료 없음 또는 불일치']});continue;}
      // Never trust an old eligible label or its frozen risk snapshot. Re-evaluate
      // the archived price evidence at the original cutoff using CURRENT risk.
      const current=assess({coin:p.coin,side:p.side,coinRows:t.evidence?.coin?.rows,btcRows:t.evidence?.btc?.rows,quarterRows:t.evidence?.confirmation?.rows,asOf:t.asOf,now,risk});
      const checked={...inspected.candidate,timing:current};
      if(current.status!=='eligible')excluded.push({candidate:checked,reasons:current.reasons});else ranked.push(checked);
    }
    ranked.sort((a,b)=>Number(!a.selection.ready)-Number(!b.selection.ready)||a.selection.distanceAtr-b.selection.distanceAtr||a.selection.spreadBps-b.selection.spreadBps||b.selection.volume24h-a.selection.volume24h||(a.plan.coin<b.plan.coin?-1:a.plan.coin>b.plan.coin?1:0));
    return {selected:ranked[0]||null,ranked,excluded,baselineSelected:base.selected,policy:POLICY,baselinePolicy:base.policy};
  }
  return {POLICY,momentum,confirmation,assess,rank};
});
