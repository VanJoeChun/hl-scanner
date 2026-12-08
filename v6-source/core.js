(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HLCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const VERSION = 'hl-core-v3.1.1';
  const DEFAULTS = Object.freeze({capital:200,riskPct:0.5,totalRiskPct:2,maxLeverage:1,minVolume:1e6,takerFee:0.00045,slippageBps:2,holdHours:8,ttlMinutes:30,stopAtr:0.75});
  const intervals = Object.freeze({'1m':60000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000});
  const signalIntervals = ['15m','1h','4h','1d'];
  const finite = x => Number.isFinite(Number(x));

  function sameCompletedWindow(a,b) {
    return Number.isFinite(a)&&Number.isFinite(b)&&signalIntervals.every(iv=>Math.floor(a/intervals[iv])===Math.floor(b/intervals[iv]));
  }
  function signalIsCurrent(signal,now) {
    return Boolean(signal?.closedTimes&&Number.isFinite(now)&&signalIntervals.every(iv=>signal.closedTimes[iv]===Math.floor(now/intervals[iv])*intervals[iv]-1));
  }

  function closedCandles(rows, interval, asOf, minBars = 150) {
    const ms = intervals[interval];
    if (!ms || !Number.isFinite(asOf) || !Array.isArray(rows)) throw new Error('캔들 요청 형식 오류');
    const unique = new Map();
    for (const row of rows) {
      const t = Number(row.t);
      if (!Number.isSafeInteger(t) || t % ms !== 0) throw new Error('캔들 시작 시각 오류');
      if (t + ms > asOf) continue; // Never use any OHLC value from an unfinished candle.
      const k = {t,T:t+ms-1,o:Number(row.o),h:Number(row.h),l:Number(row.l),c:Number(row.c),v:Number(row.v)};
      if (![k.o,k.h,k.l,k.c,k.v].every(Number.isFinite) || Math.min(k.o,k.h,k.l,k.c)<=0 || k.v<0 || k.h<Math.max(k.o,k.c,k.l) || k.l>Math.min(k.o,k.c,k.h)) throw new Error('캔들 OHLCV 오류');
      if (row.T !== undefined && Number(row.T)!==k.T && Number(row.T)!==t+ms) throw new Error('캔들 종료 시각 오류');
      const old = unique.get(t);
      if (old && ['o','h','l','c','v'].some(key=>old[key]!==k[key])) throw new Error('서로 다른 중복 캔들');
      unique.set(t,k);
    }
    const out = Array.from(unique.values()).sort((a,b)=>a.t-b.t);
    if (out.length<minBars) throw new Error(`완료봉 부족 (${out.length}/${minBars})`);
    if (!out.length || out[out.length-1].t !== Math.floor(asOf/ms)*ms-ms) throw new Error('최신 완료봉 누락');
    for (let i=1;i<out.length;i++) if (out[i].t!==out[i-1].t+ms) throw new Error('캔들 중간 누락');
    return out;
  }

  function emaLast(values,n) {
    if (!Number.isInteger(n)||n<1||values.length<n||!values.every(Number.isFinite)) throw new Error('EMA 자료 부족/오류');
    let value=values.slice(0,n).reduce((a,b)=>a+b,0)/n;
    const alpha=2/(n+1);
    for(let i=n;i<values.length;i++) value+=alpha*(values[i]-value);
    return value;
  }
  function atr(candles,n=14) {
    if (!Number.isInteger(n)||n<1||candles.length<n+1) throw new Error('ATR 자료 부족');
    const tr=[];
    for(let i=1;i<candles.length;i++) tr.push(Math.max(candles[i].h-candles[i].l,Math.abs(candles[i].h-candles[i-1].c),Math.abs(candles[i].l-candles[i-1].c)));
    if (!tr.every(Number.isFinite)) throw new Error('ATR 자료 오류');
    let value=tr.slice(0,n).reduce((a,b)=>a+b,0)/n;
    for(let i=n;i<tr.length;i++) value=(value*(n-1)+tr[i])/n;
    return value;
  }

  function evaluate(u,frames,btcDaily,asOf) {
    const D=frames['1d'],H=frames['4h'],O=frames['1h'],Q=frames['15m'];
    for(const rows of [D,H,O,Q,btcDaily]) if (!Array.isArray(rows)||rows.length<150) throw new Error('지표 준비봉 부족');
    for(const rows of [D,H,O,Q,btcDaily]) if (rows.at(-1).T>=asOf) throw new Error('미완성 캔들로 신호 계산 불가');
    if (D.at(-1).t!==btcDaily.at(-1).t) throw new Error('BTC 비교 기준일 불일치');
    const values=rows=>rows.map(k=>k.c);
    const dc=values(D),hc=values(H),oc=values(O),qc=values(Q),bc=values(btcDaily);
    const d20=emaLast(dc,20),d50=emaLast(dc,50),dclose=dc.at(-1);
    const side=dclose>d50&&d20>d50?'L':dclose<d50&&d20<d50?'S':null;
    if (!side) return null;
    const h20=emaLast(hc,20),h50=emaLast(hc,50),o20=emaLast(oc,20),o50=emaLast(oc,50),q20=emaLast(qc,20),q50=emaLast(qc,50);
    const atr1h=atr(O),atr4h=atr(H);
    if (!(atr1h>0 && atr4h>0)) throw new Error('ATR 0 / 가격 변동 없음');
    const ext=(hc.at(-1)-h20)/atr4h;
    const rs=(dclose/dc.at(-15)-1)-(bc.at(-1)/bc.at(-15)-1);
    const funding=Number(u.funding??u.f);
    if(!Number.isFinite(funding)) throw new Error('펀딩 값 누락');
    const long=side==='L';
    const criteria=[
      {name:'일봉 방향',pass:true,value:{close:dclose,ema20:d20,ema50:d50}},
      long?{name:'BTC 대비 14일',pass:rs>0,value:rs}:{name:'4시간 방향',pass:hc.at(-1)<h50&&h20<h50,value:{close:hc.at(-1),ema20:h20,ema50:h50}},
      {name:'4시간 과열',pass:long?Math.abs(ext)<=1.5:ext>=-1&&ext<=1.5,value:ext},
      {name:'현재 펀딩',pass:long?funding<1e-4:funding>-2e-5,value:funding},
      {name:'1시간 방향',pass:long?o20>o50&&oc.at(-1)>o50:o20<o50&&oc.at(-1)<o50,value:{close:oc.at(-1),ema20:o20,ema50:o50}},
      {name:'15분 방향',pass:long?q20>q50:q20<q50,value:{ema20:q20,ema50:q50}}
    ];
    return {coin:u.coin??u.n??u.name,side,score:criteria.filter(k=>k.pass).length,criteria,asOf,closedAt:Q.at(-1).T,closedTimes:Object.fromEntries(Object.entries(frames).map(([key,v])=>[key,v.at(-1).T])),q20,o20,atr1h,szDecimals:Number(u.szDecimals??u.sz),maxLeverage:Number(u.maxLeverage??u.ml),funding,ext,rs};
  }

  function normalizeBook(raw,receivedAt=Date.now()) {
    const normalize=rows=>rows.map(row=>({px:Number(row.px),sz:Number(row.sz)}));
    const levels=raw.levels??[raw.bids,raw.asks];
    if (!levels || !Array.isArray(levels[0]) || !Array.isArray(levels[1])) throw new Error('호가 형식 오류');
    const bids=normalize(levels[0]),asks=normalize(levels[1]);
    if (!bids.length||!asks.length||![...bids,...asks].every(k=>k.px>0&&k.sz>0&&Number.isFinite(k.px)&&Number.isFinite(k.sz))) throw new Error('유효 호가 없음');
    if (bids.some((k,i)=>i&&k.px>=bids[i-1].px)||asks.some((k,i)=>i&&k.px<=asks[i-1].px)||bids[0].px>=asks[0].px) throw new Error('호가 순서/스프레드 오류');
    const time=Number(raw.time);
    if (!Number.isFinite(time)||!Number.isFinite(receivedAt)) throw new Error('호가 시각 누락');
    return {coin:raw.coin,time,receivedAt,bids,asks};
  }
  function freshBook(book,now,maxAge=2500) {
    return Boolean(book && Number.isFinite(now) && now-book.time>=-1000 && now-book.time<=maxAge && now-book.receivedAt>=0 && now-book.receivedAt<=maxAge);
  }
  function tickSize(price,szDecimals) {
    if (!(price>0)||!Number.isInteger(szDecimals)||szDecimals<0||szDecimals>6) throw new Error('가격/수량 단위 오류');
    if(price>=10000) return 1;
    return Math.max(10**(-Math.max(0,6-szDecimals)),10**(Math.floor(Math.log10(price))-4));
  }
  function roundPrice(price,szDecimals,mode='nearest') {
    if(!['nearest','floor','ceil'].includes(mode)) throw new Error('반올림 방향 오류');
    const tick=tickSize(price,szDecimals),scaled=price/tick;
    const units=mode==='floor'?Math.floor(scaled+1e-9):mode==='ceil'?Math.ceil(scaled-1e-9):Math.round(scaled);
    const decimals=Math.max(0,6-szDecimals);
    const out=Number((units*tick).toFixed(decimals));
    if(!(out>0)) throw new Error('가격 최소 단위 미달');
    return out;
  }
  function floorQty(qty,szDecimals) {
    if (!Number.isFinite(qty)||qty<0||!Number.isInteger(szDecimals)||szDecimals<0||szDecimals>6) throw new Error('수량 단위 오류');
    const scale=10**szDecimals;
    return Math.floor(qty*scale+1e-9)/scale;
  }
  function priceString(price,szDecimals) {
    if (!Number.isFinite(price)) return '—';
    return price.toFixed(Math.max(0,6-szDecimals)).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
  }

  function buildPlan(signal,book,input={},now=Date.now()) {
    const settings={...DEFAULTS,...input},reasons=[];
    const plan={valid:false,reasons,coin:signal.coin,side:signal.side,szDecimals:signal.szDecimals,settings:{...settings},signal:JSON.parse(JSON.stringify(signal)),book:JSON.parse(JSON.stringify(book)),feeRate:settings.takerFee,slippageBps:settings.slippageBps,expiresAt:Math.min(now,Number.isFinite(signal.asOf)?signal.asOf:now)+settings.ttlMinutes*60000};
    if(signal.timingExpiresAt!==undefined){
      if(!Number.isSafeInteger(signal.timingExpiresAt)||signal.timingExpiresAt!==(Math.floor(signal.asOf/60000)+1)*60000)reasons.push('단기 방향 유효시간 오류');
      else plan.expiresAt=Math.min(plan.expiresAt,signal.timingExpiresAt);
    }
    if(signal.score!==6) reasons.push('6개 조건을 모두 충족하지 않음');
    if(!freshBook(book,now)) reasons.push('호가가 오래되었거나 시계가 맞지 않음');
    if(book.coin!==signal.coin) reasons.push('호가 종목 불일치');
    if(now>=plan.expiresAt || signal.asOf>now+1000) reasons.push('신호 관찰 유효시간 만료/시계 오류');
    if(signal.closedTimes && !signalIsCurrent(signal,now)) reasons.push('최신 완료봉으로 재검증 필요');
    if(signal.fundingObservedAt!==undefined && (!Number.isFinite(signal.fundingObservedAt) || now-signal.fundingObservedAt>15000 || signal.fundingObservedAt-now>1000)) reasons.push('펀딩 관측값이 오래되었거나 시계가 맞지 않음');
    for(const key of ['capital','riskPct','totalRiskPct','maxLeverage','ttlMinutes']) if(!(finite(settings[key])&&Number(settings[key])>0)) reasons.push(`설정 오류: ${key}`);
    for(const key of ['takerFee','slippageBps','holdHours']) if(!(finite(settings[key])&&Number(settings[key])>=0)) reasons.push(`설정 오류: ${key}`);
    if(!(finite(settings.stopAtr)&&Number(settings.stopAtr)>0&&Number(settings.stopAtr)<=10)) reasons.push('설정 오류: stopAtr');
    if(settings.riskPct>100||settings.totalRiskPct>100||settings.takerFee>=0.1||settings.slippageBps>=1000) reasons.push('비용/위험 설정 범위 오류');
    if (!['L','S'].includes(signal.side)||!(signal.q20>0)||!(signal.o20>0)||!(signal.atr1h>0)||!(signal.maxLeverage>0)||!Number.isFinite(signal.funding)) reasons.push('신호 가격/단위 오류');
    if (reasons.length) return plan;
    const dir=signal.side==='L'?1:-1,sz=signal.szDecimals,slip=settings.slippageBps/10000,fee=settings.takerFee;
    try {
      const rawEntry=dir===1?Math.min(book.asks[0].px,signal.q20):Math.max(book.bids[0].px,signal.q20);
      const entry=roundPrice(rawEntry,sz,dir===1?'floor':'ceil');
      // The default preserves v3.1.1. Only explicitly labelled shadow policies change this multiplier.
      // EMA20 anchoring, the 0.1% buffer and exchange rounding still determine the actual stop distance.
      const rawStop=dir===1?Math.min(signal.o20,entry-settings.stopAtr*signal.atr1h)*.999:Math.max(signal.o20,entry+settings.stopAtr*signal.atr1h)*1.001;
      const stop=roundPrice(rawStop,sz,dir===1?'floor':'ceil'),R=dir*(entry-stop);
      const tp1=roundPrice(entry+dir*R,sz,dir===1?'floor':'ceil'),tp2=roundPrice(entry+dir*3*R,sz,dir===1?'floor':'ceil');
      if(!(R>0&&dir*(tp1-entry)>0&&dir*(tp2-tp1)>0)) throw new Error('반올림 후 진입·손절·익절 가격이 겹침');
      const entryExecution=entry*(1+dir*slip),stopExecution=stop*(1-dir*slip);
      const fundingPerUnit=entry*Math.max(0,dir*signal.funding)*settings.holdHours;
      const perUnitLoss=dir*(entryExecution-stopExecution)+fee*(entryExecution+stopExecution)+fundingPerUnit;
      if(!(perUnitLoss>0&&Number.isFinite(perUnitLoss))) throw new Error('위험 계산 오류');
      const riskBudget=settings.capital*settings.riskPct/100;
      const leverage=Math.min(settings.maxLeverage,signal.maxLeverage);
      const liquidationPx=(dir===1?book.bids[0].px:book.asks[0].px)*(1-dir*slip);
      // Leave room for both fees, spread and adverse slip in post-entry equity.
      // Top-of-book is only a sizing bound; the paper engine rechecks actual depth.
      const leverageHeadroomPerUnit=entryExecution*fee+Math.max(0,dir*(entryExecution-liquidationPx))+liquidationPx*fee;
      const leverageDenominator=entryExecution+leverage*leverageHeadroomPerUnit;
      let qty=floorQty(Math.min(riskBudget/perUnitLoss,settings.capital*leverage/leverageDenominator),sz);
      // Guard against floating point flooring adding a lot beyond a hard bound.
      if(qty*perUnitLoss>riskBudget+1e-10||qty*leverageDenominator>settings.capital*leverage+1e-10) qty=floorQty(Math.max(0,qty-10**(-sz)),sz);
      const half=floorQty(qty/2,sz),rest=Number((qty-half).toFixed(sz));
      const notional=qty*entryExecution,estimatedLoss=qty*perUnitLoss,fundingReserve=qty*fundingPerUnit;
      Object.assign(plan,{entry,stop,tp1,tp2,R,qty,half,rest,notional,riskBudget,estimatedLoss,fundingReserve,fundingPerUnit,perUnitLoss,entryExecution,stopExecution,leverage:notional/settings.capital,leverageHeadroomPerUnit,projectedEquity:settings.capital-qty*leverageHeadroomPerUnit});
      if(!(qty>0&&half>0&&rest>0)) reasons.push('수량 단위 때문에 2회 분할 불가');
      if(qty*entry<10) reasons.push('전체 명목금액이 10 USDC 미만');
      if(Math.min(half*entry,half*tp1,rest*entry,rest*tp2,half*stop,rest*stop)<10) reasons.push('분할 청산 금액이 10 USDC 미만 (보수적 최소금액 정책)');
      const netExit=(qty,price)=>qty*(dir*(price*(1-dir*slip)-entryExecution)-fee*(entryExecution+price*(1-dir*slip))-fundingPerUnit);
      const beRaw=(dir*entryExecution+fee*entryExecution+fundingPerUnit)/(dir-fee)/(1-dir*slip);
      plan.breakEvenStop=roundPrice(beRaw,sz,dir===1?'ceil':'floor');
      plan.netAtStop=-estimatedLoss;
      plan.netAtTargets=netExit(half,tp1)+netExit(rest,tp2);
      plan.netAtTp1ThenBE=netExit(half,tp1)+netExit(rest,plan.breakEvenStop);
      plan.netRR=plan.netAtTargets/estimatedLoss;
      if (dir*(book.bids[0].px-tp1)>=0 && dir===1 || dir*(book.asks[0].px-tp1)>=0 && dir===-1) reasons.push('진입 전 이미 1차 목표가를 지나감');
      if(dir*(plan.breakEvenStop-tp1)>=0) reasons.push('비용 포함 잔여 손익분기 가격이 1차 목표가 이상');
      plan.valid=reasons.length===0;
    } catch(error) { reasons.push(error.message); }
    return plan;
  }
  return {VERSION,DEFAULTS,intervals,sameCompletedWindow,signalIsCurrent,closedCandles,emaLast,atr,evaluate,normalizeBook,freshBook,tickSize,roundPrice,floorQty,priceString,buildPlan};
});
