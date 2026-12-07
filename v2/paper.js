/* Prospective, browser-local hypothetical fills only. No exchange order code. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.HLPaper = factory(root.HLCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';
  const EPS = 1e-9, DELAY = 250, GAP = 15000;
  const clone = x => JSON.parse(JSON.stringify(x));
  const dir = s => s === 'L' ? 1 : -1;
  const stable = x => x && typeof x === 'object' ? (Array.isArray(x) ? '[' + x.map(stable).join(',') + ']' : '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}') : JSON.stringify(x);
  function hash(x) { let h = 2166136261; for (const c of stable(x)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(16); }
  function emit(a, type, now, data) { const e = Object.assign({seq:a.events.length + 1,type,time:now}, data || {}); a.events.push(e); return e; }
  function createAccount(settings, now = Date.now()) {
    const s = Object.assign({}, C.DEFAULTS, settings);
    if (!(s.capital > 0 && s.takerFee >= 0 && s.slippageBps >= 0 && s.maxLeverage > 0 && s.totalRiskPct > 0)) throw Error('Invalid account settings');
    return {version:C.VERSION, id:'paper-' + now + '-' + hash(s), createdAt:now, settings:clone(s), initial:s.capital,cash:s.capital,fees:0,funding:0,slippageCost:0,signals:[],positions:[],fills:[],events:[],fundingRows:{},unresolvedFunding:{},lastFundingHour:Math.floor(now / 3600000) * 3600000,books:{},quality:{incomplete:false,reasons:[]},highWater:s.capital,maxDrawdown:0};
  }
  function signalId(plan) {
    const signal = plan.signal || {};
    const close = signal.closedAt && typeof signal.closedAt === 'object' ? signal.closedAt['15m'] : signal.closedAt;
    return [C.VERSION,plan.coin,plan.side,close || Math.floor((signal.asOf || 0) / 900000) * 900000,hash(plan.settings || {})].join('|');
  }
  function active(a) { return a.positions.filter(p => p.remaining > EPS); }
  function depth(book, side, qty, slip) {
    const levels = side === 'buy' ? book.asks : book.bids;
    let left = qty, ntl = 0;
    for (const x of levels || []) { const take = Math.min(left,x.sz); ntl += take * x.px; left -= take; if (left <= EPS) break; }
    if (left > EPS || !(qty > 0)) return null;
    const raw = ntl / qty, price = raw * (1 + (side === 'buy' ? 1 : -1) * slip / 10000);
    return {price,raw,slippageCost:Math.abs(price - raw) * qty};
  }
  function positionNet(p) { return p.gross - p.fees + p.funding; }
  function valuation(a) {
    let unrealized = 0, grossExposure = 0, projectedExitCost = 0;
    const missingDepth=[];
    for (const p of active(a)) {
      const b = a.books[p.coin], fill = b && depth(b,p.side === 'L' ? 'sell' : 'buy',p.remaining,a.settings.slippageBps);
      if (!fill) missingDepth.push(p.coin);
      else {
        const px=fill.price,fee=p.remaining*px*p.feeRate;
        unrealized += dir(p.side) * p.remaining * (px - p.entryPx) - fee;
        projectedExitCost+=fee+fill.slippageCost;
      }
      grossExposure += p.remaining * (b ? (b.bids[0].px + b.asks[0].px) / 2 : p.entryPx);
    }
    return {unrealized:missingDepth.length?null:unrealized,grossExposure,equity:missingDepth.length?null:a.cash + unrealized,projectedExitCost,missingDepth};
  }
  function reserved(a, exclude) {
    let gross = 0, risk = 0, count = 0;
    for (const s of a.signals) {
      if (s.id === exclude) continue;
      if (s.status === 'waiting' || s.status === 'entry_pending') { gross += s.plan.notional; risk += s.plan.estimatedLoss; count++; }
      else if (s.positionId) {
        const p = a.positions.find(x => x.id === s.positionId);
        if (p && p.remaining > EPS) {
          const adverse = p.stop * (1 - dir(p.side) * a.settings.slippageBps / 10000);
          risk += Math.max(0, dir(p.side) * p.remaining * (p.entryPx - adverse) + p.remaining * adverse * p.feeRate + p.entryFee * p.remaining / p.qty + (s.plan.fundingReserve || 0) * p.remaining / p.qty);
          const b=a.books[p.coin]; gross += p.remaining * (b ? (b.bids[0].px+b.asks[0].px)/2 : p.entryPx); count++;
        }
      }
    }
    return {gross,risk,count};
  }
  function capacity(a, plan, exclude, proposedGross, proposedRisk, equityCost=0) {
    const v=valuation(a), r=reserved(a,exclude);
    if (v.missingDepth.length) return '호가 깊이 부족으로 기존 포지션 평가 불가';
    const equity=v.equity-equityCost;
    if (!(equity > 0)) return '계좌 자산이 0 이하';
    if (r.count >= 3) return '동시 모의 포지션/예약 3개 한도';
    if (r.gross + proposedGross > equity * Math.min(a.settings.maxLeverage,plan.maxLeverage || plan.signal?.maxLeverage || a.settings.maxLeverage) + EPS) return '공유 계좌 총 명목노출 한도';
    if (r.risk + proposedRisk > equity * a.settings.totalRiskPct / 100 + EPS) return '공유 계좌 총 손절 위험 한도';
    return null;
  }
  function register(a, plan, now = Date.now()) {
    const id=signalId(plan), duplicate=a.signals.find(s=>s.id === id);
    if (duplicate) return duplicate;
    const s={id,coin:plan.coin,side:plan.side,createdAt:now,plan:clone(plan),status:'waiting',registeredBookTime:plan.book?.time || 0};
    a.signals.push(s);
    let why;
    if (!plan.valid) { s.status='rejected'; why=(plan.reasons || []).join('; '); }
    else if (now >= plan.expiresAt) { s.status='expired'; why='이미 만료된 계획'; }
    else if (a.quality.incomplete || Object.keys(a.unresolvedFunding).length) { s.status='blocked'; why='관찰 공백 또는 미확정 펀딩'; }
    else if (a.signals.some(x=>x.id !== id && x.coin === plan.coin && ['waiting','entry_pending','open','partial'].includes(x.status))) { s.status='blocked'; why='같은 종목의 활성 계획'; }
    else if (stable(plan.settings) !== stable(a.settings)) { s.status='blocked'; why='계획 설정과 공유 계좌 설정이 다름'; }
    else if ((why=capacity(a,plan,id,plan.notional,plan.estimatedLoss))) s.status='blocked';
    if (why) s.reason=why;
    emit(a,'signal_registered',now,{signalId:id,status:s.status,reason:why || null,plan:clone(plan)});
    return s;
  }
  function markGap(a, reason, now = Date.now()) {
    a.quality.incomplete=true;
    if (!a.quality.reasons.includes(reason)) { a.quality.reasons.push(reason); emit(a,'observation_gap',now,{reason}); }
    for (const s of a.signals) if (['waiting','entry_pending'].includes(s.status)) { s.status='cancelled';s.reason='관찰 공백';delete s.pending;emit(a,'signal_cancelled',now,{signalId:s.id,reason:'관찰 공백'}); }
    for (const p of active(a)) p.exitPending=null;
  }
  function ownQty(a, coin, hour, positionId) {
    return a.fills.filter(f=>f.coin===coin && f.time < hour && (!positionId || f.positionId===positionId)).reduce((q,f)=>q + (f.type==='entry'?f.qty:-f.qty),0);
  }
  function discoverFunding(a, now) {
    const end=Math.floor(now / 3600000) * 3600000;
    for (let h=a.lastFundingHour + 3600000;h<=end;h+=3600000) {
      const coins=[...new Set(a.fills.filter(f=>f.time<h).map(f=>f.coin))];
      for (const coin of coins) if (ownQty(a,coin,h)>EPS) {
        const key=coin+'|'+h;
        if (!a.fundingRows[key]) a.unresolvedFunding[key]={coin,time:h,reason:'확정 펀딩 및 경계 직전 오라클 대기'};
      }
    }
    a.lastFundingHour=Math.max(a.lastFundingHour,end);
  }
  function applyFunding(a,row,oracle,now=Date.now()) {
    discoverFunding(a,now);
    const hour=Math.round(Number(row.time)/3600000)*3600000;
    if (!row.coin || !Number.isFinite(Number(row.fundingRate)) || Math.abs(hour-Number(row.time))>5000 || hour>now) return false;
    const key=row.coin+'|'+hour;
    if (a.fundingRows[key]) return false;
    const qty=ownQty(a,row.coin,hour);
    if (!(qty>EPS)) return false;
    if (!(oracle && Number.isFinite(oracle.price) && oracle.price>0 && oracle.time<=hour && hour-oracle.time<=5000)) {
      a.unresolvedFunding[key]={coin:row.coin,time:hour,reason:'경계 직전 5초 이내 오라클 없음',fundingRate:Number(row.fundingRate)};
      return false;
    }
    let payment=0;
    for (const p of a.positions.filter(p=>p.coin===row.coin)) {
      const q=ownQty(a,row.coin,hour,p.id);
      if (q>EPS) { const x=-dir(p.side)*q*oracle.price*Number(row.fundingRate);p.funding+=x;payment+=x; }
    }
    a.cash+=payment;a.funding+=payment;
    a.fundingRows[key]={coin:row.coin,time:hour,rate:Number(row.fundingRate),qty,oracle:clone(oracle),payment,recordedAt:now};
    delete a.unresolvedFunding[key];emit(a,'funding',now,clone(a.fundingRows[key]));
    return true;
  }
  function enter(a,s,book,now) {
    const p=s.plan, f=depth(book,p.side==='L'?'buy':'sell',p.qty,p.slippageBps);
    if (!f) { s.status='blocked';s.reason='관측 호가 깊이 부족';emit(a,'entry_blocked',now,{signalId:s.id,reason:s.reason,book:clone(book)});return; }
    const stopPx=p.stop*(1-dir(p.side)*p.slippageBps/10000);
    const risk=dir(p.side)*p.qty*(f.price-stopPx)+p.qty*(f.price+stopPx)*p.feeRate+(p.fundingReserve||0);
    const liquidation=depth(book,p.side==='L'?'sell':'buy',p.qty,p.slippageBps);
    const equity=valuation(a).equity;
    const dynamicBudget=Math.min(p.riskBudget,equity*a.settings.riskPct/100);
    const projectedEntryCost=liquidation ? p.qty*f.price*p.feeRate+p.qty*liquidation.price*p.feeRate-dir(p.side)*p.qty*(liquidation.price-f.price) : Infinity;
    const grossPrice=Math.max(f.price,(book.bids[0].px+book.asks[0].px)/2);
    const why=!liquidation?'진입 직후 청산 호가 깊이 부족':risk>dynamicBudget+EPS?'실제 지연 모의 진입의 비용 포함 위험 초과':capacity(a,p,s.id,p.qty*grossPrice,risk,projectedEntryCost);
    if (why || !(dir(p.side)*(f.price-p.stop)>0 && dir(p.side)*(p.tp1-f.price)>0)) {
      s.status='blocked';s.reason=why || '지연 후 가격 구조 무효';emit(a,'entry_blocked',now,{signalId:s.id,reason:s.reason,risk,book:clone(book)});return;
    }
    const fee=p.qty*f.price*p.feeRate;
    const pos={id:'pos-'+s.id,signalId:s.id,coin:p.coin,side:p.side,qty:p.qty,remaining:p.qty,entryPx:f.price,stop:p.stop,tp1:p.tp1,tp2:p.tp2,tp1Qty:p.half,tp1Done:false,szDecimals:p.szDecimals,feeRate:p.feeRate,entryFee:fee,fees:fee,gross:0,funding:0,openedAt:now,exitPending:null};
    a.positions.push(pos);s.positionId=pos.id;s.status='open';delete s.pending;
    a.cash-=fee;a.fees+=fee;a.slippageCost+=f.slippageCost;
    const fill={type:'entry',positionId:pos.id,signalId:s.id,coin:p.coin,side:p.side,qty:p.qty,price:f.price,rawPrice:f.raw,fee,slippageCost:f.slippageCost,time:now,exchangeTime:book.time,book:clone(book)};
    a.fills.push(fill);emit(a,'entry_fill',now,clone(fill));
  }
  function exit(a,p,book,now) {
    const pending=p.exitPending,s=a.signals.find(x=>x.id===p.signalId);
    const qty=pending.reason==='tp1'?Math.min(p.remaining,p.tp1Qty):p.remaining;
    const f=depth(book,p.side==='L'?'sell':'buy',qty,a.settings.slippageBps);
    if (!f) { emit(a,'exit_depth_missing',now,{positionId:p.id,qty,book:clone(book)});return; }
    if(qty*f.price<10-EPS) {
      const reason='실제 모의 청산 금액이 10 USDC 미만: 보수적 최소금액 정책상 미체결';
      if(!a.quality.reasons.includes(reason)){a.quality.incomplete=true;a.quality.reasons.push(reason);emit(a,'exit_below_minimum',now,{positionId:p.id,qty,notional:qty*f.price,book:clone(book)});}
      return; // Preserve the liability; do not fabricate an executable dust close.
    }
    const fee=qty*f.price*p.feeRate,gross=dir(p.side)*qty*(f.price-p.entryPx);
    a.cash+=gross-fee;a.fees+=fee;a.slippageCost+=f.slippageCost;p.fees+=fee;p.gross+=gross;
    p.remaining=C.floorQty(Math.max(0,p.remaining-qty),p.szDecimals);p.exitPending=null;
    const fill={type:'exit',reason:pending.reason,positionId:p.id,signalId:p.signalId,coin:p.coin,side:p.side,qty,price:f.price,rawPrice:f.raw,gross,fee,slippageCost:f.slippageCost,time:now,exchangeTime:book.time,book:clone(book)};
    a.fills.push(fill);emit(a,'exit_fill',now,clone(fill));
    if (p.remaining<=EPS) { p.remaining=0;p.closedAt=now;s.status='closed';emit(a,'position_closed',now,{positionId:p.id,net:positionNet(p)}); }
    else {
      p.tp1Done=true;s.status='partial';
      // Remaining leg alone: recover its allocated entry fee + adverse funding and exit costs.
      const perEntry=p.entryFee/p.qty, adverseFunding=Math.max(0,-p.funding)/p.qty+(s.plan.fundingReserve||0)/p.qty;
      const d=dir(p.side),slip=a.settings.slippageBps/10000;
      const breakEven=p.side==='L'?(p.entryPx+perEntry+adverseFunding)/((1-slip)*(1-p.feeRate)):(p.entryPx-perEntry-adverseFunding)/((1+slip)*(1+p.feeRate));
      const rounded=C.roundPrice(breakEven,p.szDecimals,p.side==='L'?'ceil':'floor');
      p.stop=p.side==='L'?Math.max(p.stop,rounded):Math.min(p.stop,rounded);
      emit(a,'stop_raised',now,{positionId:p.id,stop:p.stop,reason:'남은 수량의 비용 포함 추정 본전; 미래 펀딩/갭 별도'});
    }
  }
  function isLater(book,pending,now) { return now-pending.at>=DELAY && book.time>pending.bookTime && book.receivedAt>pending.receivedAt; }
  function onBook(a,book,now=Date.now()) {
    const before=a.events.length;discoverFunding(a,now);
    if (!C.freshBook(book,now)) { emit(a,'stale_book',now,{coin:book.coin,time:book.time});return a.events.slice(before); }
    const prev=a.books[book.coin];
    if (prev && book.time<=prev.time) return [];
    const waiting=a.signals.filter(s=>s.coin===book.coin && ['waiting','entry_pending'].includes(s.status));
    const waitingGap=waiting.some(s=>now-Math.max(s.createdAt,prev?.receivedAt || 0)>GAP);
    const openGap=active(a).some(p=>p.coin===book.coin) && (!prev || now-prev.receivedAt>GAP);
    if (waitingGap || openGap) markGap(a,book.coin+' 호가 관찰 15초 초과 공백',now);
    a.books[book.coin]=clone(book);
    // Exits first. A later quote executes a pending trigger, including gaps through stops.
    for (const p of active(a).filter(x=>x.coin===book.coin)) {
      const px=p.side==='L'?book.bids[0].px:book.asks[0].px,d=dir(p.side);
      if (p.exitPending) {
        if (p.exitPending.reason!=='stop' && d*(px-p.stop)<=0) {
          const supersedes=p.exitPending.reason;
          p.exitPending={reason:'stop',at:now,bookTime:book.time,receivedAt:book.receivedAt};
          emit(a,'exit_trigger',now,{positionId:p.id,reason:'stop',supersedes,book:clone(book)});
        } else if (isLater(book,p.exitPending,now)) exit(a,p,book,now);
        continue;
      }
      let reason=d*(px-p.stop)<=0?'stop':(!p.tp1Done && d*(px-p.tp1)>=0?'tp1':(p.tp1Done && d*(px-p.tp2)>=0?'tp2':null));
      if (reason) { p.exitPending={reason,at:now,bookTime:book.time,receivedAt:book.receivedAt};emit(a,'exit_trigger',now,{positionId:p.id,reason,book:clone(book)}); }
    }
    for (const s of a.signals.filter(x=>x.coin===book.coin && ['waiting','entry_pending'].includes(x.status))) {
      if (now>=s.plan.expiresAt) { s.status='expired';delete s.pending;emit(a,'signal_expired',now,{signalId:s.id});continue; }
      if (a.quality.incomplete || Object.keys(a.unresolvedFunding).length) { s.status='blocked';s.reason='관찰 공백 또는 미확정 펀딩';emit(a,'entry_blocked',now,{signalId:s.id,reason:s.reason});continue; }
      if (s.status==='entry_pending') { if (isLater(book,s.pending,now)) enter(a,s,book,now);continue; }
      if (book.time<=s.registeredBookTime || book.receivedAt<=s.createdAt) continue;
      const p=s.plan,d=dir(p.side),exitPx=p.side==='L'?book.bids[0].px:book.asks[0].px;
      if (d*(exitPx-p.tp1)>=0) { s.status='cancelled';s.reason='진입 전 1차 익절 수준 관측';emit(a,'signal_cancelled',now,{signalId:s.id,reason:s.reason,book:clone(book)});continue; }
      const entryPx=p.side==='L'?book.asks[0].px:book.bids[0].px;
      if (d*(entryPx-p.entry)<=0) { s.status='entry_pending';s.pending={at:now,bookTime:book.time,receivedAt:book.receivedAt};emit(a,'entry_trigger',now,{signalId:s.id,book:clone(book)}); }
    }
    const equity=valuation(a).equity;
    if (Number.isFinite(equity)) {a.highWater=Math.max(a.highWater,equity);a.maxDrawdown=Math.min(a.maxDrawdown,equity/a.highWater-1);}
    return a.events.slice(before);
  }
  function summary(a,now=Date.now()) {
    discoverFunding(a,now);
    const v=valuation(a),closed=a.positions.filter(p=>p.closedAt),wins=closed.filter(p=>positionNet(p)>0).length,r=reserved(a);
    if (Number.isFinite(v.equity)) {a.highWater=Math.max(a.highWater,v.equity);a.maxDrawdown=Math.min(a.maxDrawdown,v.equity/a.highWater-1);}
    const staleValuations=active(a).filter(p=>!a.books[p.coin] || now-a.books[p.coin].receivedAt>GAP).map(p=>p.coin);
    const quality={incomplete:a.quality.incomplete,reasons:clone(a.quality.reasons),unresolvedFunding:Object.keys(a.unresolvedFunding).length,staleValuations,missingDepthValuations:v.missingDepth,pending:now-a.createdAt<30*86400000 || closed.length<100,coverage:'관측한 호가 사이의 경로 및 실제 체결 대기열은 알 수 없음'};
    const net=Number.isFinite(v.equity)?v.equity-a.initial:null;
    return {equity:v.equity,net,realized:a.cash-a.initial,unrealized:v.unrealized,fees:a.fees,funding:a.funding,closed:closed.length,wins,winRate:closed.length?wins/closed.length:null,drawdown:a.maxDrawdown,stressNet:net===null?null:net-a.fees-a.slippageCost-v.projectedExitCost,grossExposure:v.grossExposure,reservedRisk:r.risk,quality};
  }
  return {createAccount,register,onBook,markGap,applyFunding,summary,signalId};
});
