/* Public observations -> hypothetical paper ledger. No clock, storage, network, or orders. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.HLPaper = factory(root.HLCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function paperFactory(C,candidate) {
  'use strict';
  const VERSION=candidate?'hl-paper-v6.1-candidate24':'hl-paper-v6.1', HOUR=3600000, EPS=1e-9;
  const POLICY=Object.freeze({capital:200,riskPct:0.5,totalRiskPct:0.5,maxLeverage:1,takerFee:0.00045,slippageBps:2,latencyMs:1500,entryTtlMs:30000,maxGapMs:20000,holdHours:candidate?24:8,contextMaxAgeMs:2500,oracleWindowMs:5000});
  const clone=x=>JSON.parse(JSON.stringify(x)), d=s=>s==='L'?1:-1;
  const positive=x=>typeof x==='number'&&Number.isFinite(x)&&x>0;
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const stable=x=>x&&typeof x==='object'?(Array.isArray(x)?'['+x.map(stable).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}'):JSON.stringify(x);
  const assert=(ok,why)=>{if(!ok)throw Error(why);};
  function freeze(x){if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
  function safe(x,depth=0){
    assert(depth<35,'Ledger nesting too deep');
    if(typeof x==='number') assert(Number.isFinite(x),'Non-finite ledger number');
    if(x&&typeof x==='object'){
      assert(Array.isArray(x)||Object.getPrototypeOf(x)===Object.prototype,'Invalid ledger object');
      for(const [k,v] of Object.entries(x)){assert(!/^(?:__proto__|prototype|constructor)$|token|secret|private.?key|password|authorization|credential|signature/i.test(k),'Private/unsafe field in public ledger');safe(v,depth+1);}
    }else assert(x===null||['string','number','boolean'].includes(typeof x),'JSON data required');
  }
  function signalId(input){const p=input.plan||input;return [VERSION,C.VERSION,p.coin,p.side,stable(p.signal?.closedTimes||{})].join('|');}
  const active=a=>a.positions.filter(p=>p.remaining>EPS);
  const episode=(a,id)=>{const s=a.signals.find(s=>s.id===id);assert(s,'Unknown recommendation');return s;};
  const position=(a,id)=>{const p=a.positions.find(p=>p.id===id);assert(p,'Unknown position');return p;};
  function depth(book,side,qty,slippageBps,limit=null){
    if(!positive(qty)) return null;
    const levels=side==='buy'?book.asks:book.bids,sign=side==='buy'?1:-1;
    let left=qty,rawNotional=0;
    for(const level of levels||[]){
      const take=Math.min(left,level.sz),adverse=level.px*(1+sign*slippageBps/10000);
      // A single level through the limit invalidates the entire hypothetical AON fill.
      if(take>EPS&&limit!==null&&sign*(adverse-limit)>EPS) return null;
      rawNotional+=take*level.px;left-=take;if(left<=EPS)break;
    }
    if(left>EPS)return null;
    const raw=rawNotional/qty,price=raw*(1+sign*slippageBps/10000);
    return {raw,price,slippageCost:Math.abs(price-raw)*qty};
  }
  function validatePlan(p){
    assert(p&&p.valid===true&&typeof p.coin==='string'&&/^[A-Za-z0-9_.:@-]{1,50}$/.test(p.coin)&&['L','S'].includes(p.side),'Invalid paper plan');
    assert([p.entry,p.stop,p.tp1,p.tp2,p.breakEvenStop,p.qty,p.estimatedLoss,p.riskBudget,p.perUnitLoss,p.entryExecution].every(positive),'Invalid plan levels/risk');
    assert(Number.isInteger(p.szDecimals)&&p.szDecimals>=0&&p.szDecimals<=6,'Invalid size precision');
    assert(d(p.side)*(p.entry-p.stop)>0&&d(p.side)*(p.tp1-p.entry)>0&&d(p.side)*(p.tp2-p.tp1)>0&&d(p.side)*(p.tp1-p.breakEvenStop)>0,'Invalid plan ordering');
    assert(p.feeRate===POLICY.takerFee&&p.slippageBps===POLICY.slippageBps,'Paper fee/slippage policy differs');
    assert(p.signal&&p.signal.score===6&&(!Array.isArray(p.signal.criteria)||p.signal.criteria.every(c=>c.pass===true))&&p.signal.coin===p.coin&&p.signal.side===p.side&&p.signal.closedTimes&&C.signalIsCurrent(p.signal,p.book.receivedAt),'Plan completed-bar evidence required');
    assert(['15m','1h','4h','1d'].every(k=>Number.isSafeInteger(p.signal.closedTimes[k])),'Invalid completed-bar evidence');
  }
  function resize(p,cash){
    const q=clone(p),head=positive(p.leverageHeadroomPerUnit)?p.leverageHeadroomPerUnit:0;
    q.riskBudget=Math.min(p.riskBudget,cash*POLICY.riskPct/100);
    q.qty=C.floorQty(Math.max(0,Math.min(p.qty,q.riskBudget/p.perUnitLoss,cash/(p.entryExecution+head))),p.szDecimals);
    q.half=C.floorQty(q.qty/2,p.szDecimals);q.rest=Number((q.qty-q.half).toFixed(p.szDecimals));
    q.estimatedLoss=q.qty*p.perUnitLoss;q.notional=q.qty*p.entryExecution;
    q.fundingReserve=q.qty*(p.fundingPerUnit||0);
    return q;
  }
  function proposal(a,p,now){
    const executionPlan=resize(p,a.cash),expiresAt=Math.min(p.book.receivedAt+POLICY.entryTtlMs,Math.floor(now/900000)*900000+900000,p.expiresAt);
    let status='pending',reason=null;
    if(active(a).length||a.signals.some(s=>s.status==='pending')){status='skipped';reason='capital_busy';}
    else if(Object.keys(a.unresolvedFunding).length){status='skipped';reason='funding_unknown';}
    else if(now>=expiresAt||!C.freshBook(p.book,now)||!C.signalIsCurrent(p.signal,now)){status='unfilled';reason='entry_expired_or_stale';}
    else if(!(executionPlan.qty>0&&executionPlan.half>0&&executionPlan.rest>0)||Math.min(executionPlan.half*p.entry,executionPlan.rest*p.entry,executionPlan.half*p.stop,executionPlan.rest*p.stop)<10){status='skipped';reason='insufficient_capital_or_minimum';}
    return {executionPlan,status,reason,expiresAt};
  }
  function ownQty(a,p,hour){return a.fills.filter(f=>f.positionId===p.id&&f.time<hour).reduce((q,f)=>q+(f.type==='entry'?f.qty:-f.qty),0);}
  function fundingCompleteThrough(a,now){
    for(const p of a.positions)for(let h=Math.floor(p.openedAt/HOUR)*HOUR+HOUR;h<=Math.min(now,p.closedAt??now);h+=HOUR){const key=p.id+'|'+h;if(ownQty(a,p,h)>EPS)assert(a.fundingRows[key]||a.unresolvedFunding[key],'Missing crossed-hour funding event');}
  }
  function blank(){return {version:VERSION,settings:null,initial:0,cash:0,gross:0,fees:0,funding:0,slippageCost:0,signals:[],positions:[],fills:[],events:[],books:{},observations:{},fundingRows:{},unresolvedFunding:{},highWater:200,maxDrawdown:0,lastTime:0};}
  function updateDrawdown(a,now){
    let equity=a.cash;
    for(const p of active(a)){const b=a.books[p.coin];if(!b||now-b.receivedAt>POLICY.maxGapMs)return;const f=depth(b,p.side==='L'?'sell':'buy',p.remaining,POLICY.slippageBps);if(!f)return;equity+=d(p.side)*p.remaining*(f.price-p.entryPx)-p.remaining*f.price*POLICY.takerFee;}
    a.highWater=Math.max(a.highWater,equity);a.maxDrawdown=Math.min(a.maxDrawdown,equity/a.highWater-1);
  }
  function reduce(a,e){
    const x=e.data;
    if(e.type==='account_created'){
      assert(!a.settings&&e.seq===1&&stable(x.settings)===stable(POLICY),'Invalid initial account');
      a.settings=freeze(clone(x.settings));a.createdAt=e.time;a.initial=a.cash=200;
    }else{
      assert(a.settings,'Missing initial account');
      if(e.type!=='funding_due')fundingCompleteThrough(a,e.time);
      if(e.type==='recommendation'){
        validatePlan(x.plan);assert(x.id===signalId(x.plan)&&!a.signals.some(s=>s.id===x.id),'Duplicate/bad episode ID');
        const expected=proposal(a,x.plan,e.time);assert(x.status===expected.status&&x.reason===expected.reason&&x.expiresAt===expected.expiresAt,'Invalid recommendation status/expiry');
        assert(stable(x.executionPlan)===stable(expected.executionPlan)&&stable(x.recommendation.plan||x.recommendation)===stable(x.plan),'Recommendation snapshot/sizing does not replay');
        a.signals.push({...clone(x),createdAt:e.time,recommendation:freeze(clone(x.recommendation)),plan:freeze(clone(x.plan)),executionPlan:freeze(clone(x.executionPlan)),invalidReasons:[]});
      }else if(e.type==='observation'){
        const b=x.book;assert(C.freshBook(b,e.time)&&b.coin===x.coin,'Invalid fresh observation');
        const normalized=C.normalizeBook({coin:b.coin,time:b.time,bids:b.bids,asks:b.asks},b.receivedAt);assert(stable(normalized)===stable(b),'Noncanonical book');
        assert(['mark','observed_quote_proxy'].includes(x.basis)&&positive(x.markPx)&&positive(x.oraclePx)&&finite(x.contextReceivedAt)&&e.time-x.contextReceivedAt>=0&&e.time-x.contextReceivedAt<=POLICY.contextMaxAgeMs,'Invalid observed mark/oracle');
        assert(!a.books[x.coin]||b.time>a.books[x.coin].time,'Book did not advance');
        for(const s of a.signals.filter(s=>s.coin===x.coin&&['pending','open','partial'].includes(s.status))){const last=Math.max(s.createdAt,a.observations[x.coin]?.observedAt??0);if(e.time-last>POLICY.maxGapMs)assert(s.status!=='pending'&&s.invalidReasons.includes('observation_gap'),'Missing observation gap event');}
        a.books[x.coin]=clone(b);a.observations[x.coin]={...clone(x),observedAt:e.time};
        if(x.basis==='observed_quote_proxy')for(const s of a.signals.filter(s=>s.coin===x.coin&&['pending','open','partial'].includes(s.status)))if(!s.invalidReasons.includes('observed_quote_proxy'))s.invalidReasons.push('observed_quote_proxy');
      }else if(e.type==='entry_trigger'){
        const s=episode(a,x.signalId),o=a.observations[s.coin];assert(s.status==='pending'&&!s.pending&&o&&d(s.side)*((s.side==='L'?o.book.asks[0].px:o.book.bids[0].px)-s.executionPlan.entry)<=EPS,'Invalid entry trigger');
        s.pending={at:e.time,bookTime:o.book.time,receivedAt:o.book.receivedAt};
      }else if(e.type==='status'){
        const s=episode(a,x.signalId);assert(s.status==='pending'&&['unfilled','observation_gap'].includes(x.status),'Invalid terminal pending state');s.status=x.status;s.reason=x.reason;s.pending=null;
      }else if(e.type==='observation_gap'){
        const s=episode(a,x.signalId);if(!s.invalidReasons.includes(x.reason))s.invalidReasons.push(x.reason);
      }else if(e.type==='entry_fill'){
        const s=episode(a,x.signalId),p=s.executionPlan,o=a.observations[s.coin],b=o?.book;
        assert(s.status==='pending'&&s.pending&&e.time-s.pending.at>=POLICY.latencyMs&&e.time<s.expiresAt&&b.time>s.pending.bookTime&&b.receivedAt>s.pending.receivedAt&&!active(a).length,'Invalid delayed entry');
        const f=depth(b,p.side==='L'?'buy':'sell',p.qty,POLICY.slippageBps,p.entry);
        assert(f&&Math.abs(f.price-x.price)<EPS&&x.qty===p.qty&&x.rawPrice===f.raw,'Entry depth/limit mismatch');
        const liquidation=depth(b,p.side==='L'?'sell':'buy',p.qty,POLICY.slippageBps),stopExecution=p.stop*(1-d(p.side)*POLICY.slippageBps/10000);
        const risk=p.qty*(d(p.side)*(f.price-stopExecution)+p.feeRate*(f.price+stopExecution)+(p.fundingPerUnit||0));
        const after=liquidation&&a.cash-p.qty*f.price*p.feeRate+d(p.side)*p.qty*(liquidation.price-f.price)-p.qty*liquidation.price*p.feeRate;
        assert(liquidation&&risk<=Math.min(p.riskBudget,a.cash*.005)+EPS&&p.qty*Math.max(f.price,liquidation.price)<=after+EPS,'Entry risk/capital bound exceeded');
        assert(d(p.side)*(f.price-p.stop)>0&&d(p.side)*(p.tp1-f.price)>0,'Entry through stop/target');
        const fee=p.qty*f.price*p.feeRate,id='position|'+s.id;
        const pos={id,signalId:s.id,coin:p.coin,side:p.side,qty:p.qty,remaining:p.qty,entryPx:f.price,entryFee:fee,fees:fee,gross:0,funding:0,openedAt:e.time,stop:p.stop,tp1:p.tp1,tp2:p.tp2,tp1Qty:p.half,tp1Done:false,exitPending:null};
        a.positions.push(pos);s.positionId=id;s.status='open';s.pending=null;a.cash-=fee;a.fees+=fee;a.slippageCost+=f.slippageCost;
        a.fills.push({type:'entry',...clone(x),positionId:id,coin:p.coin,side:p.side,time:e.time,fee,slippageCost:f.slippageCost});
      }else if(e.type==='exit_trigger'){
        const p=position(a,x.positionId),o=a.observations[p.coin];assert(p.remaining>EPS&&['stop','tp1','tp2','time'].includes(x.reason)&&o,'Invalid exit trigger');
        if(x.reason==='stop')assert(d(p.side)*(o.markPx-p.stop)<=0,'Unobserved stop');
        if(x.reason==='tp1')assert(!p.tp1Done&&d(p.side)*(o.markPx-p.tp1)>=0,'Unobserved TP1');
        if(x.reason==='tp2')assert(p.tp1Done&&d(p.side)*(o.markPx-p.tp2)>=0,'Unobserved TP2');
        if(x.reason==='time')assert(e.time>=p.openedAt+POLICY.holdHours*HOUR,'Premature time exit');
        p.exitPending={reason:x.reason,at:e.time,bookTime:o.book.time,receivedAt:o.book.receivedAt};
      }else if(e.type==='exit_fill'){
        const p=position(a,x.positionId),s=episode(a,p.signalId),b=a.books[p.coin],intent=p.exitPending;
        assert(intent&&e.time-intent.at>=POLICY.latencyMs&&b.time>intent.bookTime&&b.receivedAt>intent.receivedAt&&x.reason===intent.reason,'Invalid delayed exit');
        const qty=intent.reason==='tp1'?Math.min(p.remaining,p.tp1Qty):p.remaining,f=depth(b,p.side==='L'?'sell':'buy',qty,POLICY.slippageBps);
        assert(f&&x.qty===qty&&Math.abs(x.price-f.price)<EPS&&x.rawPrice===f.raw&&qty*f.price>=10-EPS,'Exit execution mismatch');
        const fee=qty*f.price*POLICY.takerFee,gross=d(p.side)*qty*(f.price-p.entryPx);
        p.fees+=fee;p.gross+=gross;p.remaining=Number((p.remaining-qty).toFixed(s.plan.szDecimals));p.exitPending=null;
        a.cash+=gross-fee;a.gross+=gross;a.fees+=fee;a.slippageCost+=f.slippageCost;
        a.fills.push({type:'exit',...clone(x),signalId:s.id,coin:p.coin,side:p.side,time:e.time,fee,gross,slippageCost:f.slippageCost});
        if(p.remaining<=EPS){p.remaining=0;p.closedAt=e.time;s.status='closed';}
        else{p.tp1Done=true;p.stop=s.plan.breakEvenStop;s.status='partial';}
      }else if(e.type==='funding_due'){
        const p=position(a,x.positionId),qty=ownQty(a,p,x.time),key=p.id+'|'+x.time;
        assert(x.key===key&&Number.isSafeInteger(x.time)&&x.time%HOUR===0&&x.time<=e.time&&qty>EPS&&x.qty===qty&&!a.fundingRows[key]&&!a.unresolvedFunding[key],'Invalid funding boundary');
        a.unresolvedFunding[key]=clone(x);
      }else if(e.type==='funding_estimate'){
        const u=a.unresolvedFunding[x.key],p=u&&position(a,u.positionId),o=x.oracle;
        assert(u&&finite(x.rate)&&o&&positive(o.price)&&finite(o.time)&&o.kind==='near_boundary_observation'&&Math.abs(o.time-u.time)<=POLICY.oracleWindowMs&&o.time<=e.time&&x.historyTime===u.time&&Number.isSafeInteger(x.historyRawTime)&&Math.abs(x.historyRawTime-u.time)<=5000&&finite(x.observedAt)&&x.observedAt>=Math.max(u.time,x.historyRawTime)&&x.observedAt<=e.time,'Invalid funding evidence');
        const payment=-d(p.side)*u.qty*o.price*x.rate;
        a.fundingRows[x.key]={...clone(x),coin:u.coin,time:u.time,qty:u.qty,positionId:p.id,payment,amountEstimated:true};delete a.unresolvedFunding[x.key];p.funding+=payment;a.cash+=payment;a.funding+=payment;
      }else if(e.type==='execution_unfilled'){
        const p=position(a,x.positionId),s=episode(a,p.signalId);if(!s.invalidReasons.includes(x.reason))s.invalidReasons.push(x.reason);
      }else throw Error('Unknown ledger event: '+e.type);
    }
    a.lastTime=e.time;updateDrawdown(a,e.time);
  }
  function emit(a,type,now,data={}){
    assert(Number.isSafeInteger(now)&&now>=a.lastTime,'Explicit monotonic millisecond time required');safe(data);
    const e=freeze({seq:a.events.length+1,type,time:now,data:clone(data)});reduce(a,e);a.events.push(e);return e;
  }
  function createAccount(settings={},now){
    assert(settings&&typeof settings==='object','Settings object required');
    for(const [k,v] of Object.entries(POLICY))if(settings[k]!==undefined)assert(settings[k]===v,'Fixed paper policy: '+k);
    const a=blank();emit(a,'account_created',now,{settings:POLICY});return a;
  }
  function discoverFunding(a,now){
    for(const p of a.positions){
      const end=Math.min(now,p.closedAt??now),first=Math.floor(p.openedAt/HOUR)*HOUR+HOUR;
      for(let h=first;h<=end;h+=HOUR){const key=p.id+'|'+h,qty=ownQty(a,p,h);if(qty>EPS&&!a.fundingRows[key]&&!a.unresolvedFunding[key])emit(a,'funding_due',now,{key,coin:p.coin,time:h,qty,positionId:p.id});}
    }
  }
  function register(a,input,now){
    const p=input.plan||input;validatePlan(p);const id=signalId(p),old=a.signals.find(s=>s.id===id);if(old)return old;
    tick(a,now);const {executionPlan,status,reason,expiresAt}=proposal(a,p,now);
    emit(a,'recommendation',now,{id,coin:p.coin,side:p.side,recommendation:clone(input),plan:clone(p),executionPlan,status,reason,expiresAt});return episode(a,id);
  }
  function markGap(a,reason,now,coin=null){
    discoverFunding(a,now);
    for(const s of a.signals.filter(s=>(!coin||s.coin===coin)&&['pending','open','partial'].includes(s.status))){
      if(!s.invalidReasons.includes(reason))emit(a,'observation_gap',now,{signalId:s.id,reason});
      if(s.status==='pending')emit(a,'status',now,{signalId:s.id,status:'observation_gap',reason});
    }
  }
  function blockPending(a,side,reason,now){
    assert(['L','S'].includes(side)&&typeof reason==='string'&&reason.length>0,'Invalid pending-entry block');
    tick(a,now);
    for(const s of a.signals.filter(s=>s.side===side&&s.status==='pending'&&s.plan.signal?.timingExpiresAt!==undefined))emit(a,'status',now,{signalId:s.id,status:'unfilled',reason});
    return a;
  }
  function tick(a,now){
    assert(Number.isSafeInteger(now)&&now>=a.lastTime,'Explicit monotonic time required');discoverFunding(a,now);
    for(const s of a.signals.filter(s=>s.status==='pending')){
      const last=Math.max(s.createdAt,a.observations[s.coin]?.observedAt??0);
      if(now-last>POLICY.maxGapMs){markGap(a,'observation_gap',now,s.coin);continue;}
      if(now>=s.expiresAt)emit(a,'status',now,{signalId:s.id,status:'unfilled',reason:'entry_window_expired'});
    }
    for(const p of active(a)){const last=a.observations[p.coin]?.observedAt??p.openedAt;if(now-last>POLICY.maxGapMs)markGap(a,'observation_gap',now,p.coin);}
    return a;
  }
  function later(book,intent,now){return now-intent.at>=POLICY.latencyMs&&book.time>intent.bookTime&&book.receivedAt>intent.receivedAt;}
  function onObservation(a,input,now){
    const before=a.events.length;tick(a,now);const b=input.book;
    if(!C.freshBook(b,now)||!positive(input.markPx)||!positive(input.oraclePx)||!finite(input.contextReceivedAt)||now-input.contextReceivedAt<0||now-input.contextReceivedAt>POLICY.contextMaxAgeMs)return a.events.slice(before);
    if(a.books[b.coin]&&b.time<=a.books[b.coin].time)return a.events.slice(before);
    const relevant=a.signals.some(s=>s.coin===b.coin&&['pending','open','partial'].includes(s.status));if(!relevant)return a.events.slice(before);
    const basis=input.basis||'mark';emit(a,'observation',now,{coin:b.coin,book:clone(b),markPx:input.markPx,oraclePx:input.oraclePx,contextReceivedAt:input.contextReceivedAt,basis});
    if(basis!=='mark')for(const s of a.signals.filter(s=>s.coin===b.coin&&['pending','open','partial'].includes(s.status)))if(!s.invalidReasons.includes('observed_quote_proxy'))emit(a,'observation_gap',now,{signalId:s.id,reason:'observed_quote_proxy'});
    for(const p of active(a).filter(p=>p.coin===b.coin)){
      const sign=d(p.side),px=input.markPx;
      if(p.exitPending){
        if(p.exitPending.reason!=='stop'&&sign*(px-p.stop)<=0)emit(a,'exit_trigger',now,{positionId:p.id,reason:'stop'});
        else if(later(b,p.exitPending,now)){
          const qty=p.exitPending.reason==='tp1'?Math.min(p.remaining,p.tp1Qty):p.remaining,f=depth(b,p.side==='L'?'sell':'buy',qty,POLICY.slippageBps);
          if(f&&qty*f.price>=10-EPS)emit(a,'exit_fill',now,{positionId:p.id,reason:p.exitPending.reason,qty,price:f.price,rawPrice:f.raw});
          else if(!episode(a,p.signalId).invalidReasons.includes('exit_depth_or_minimum'))emit(a,'execution_unfilled',now,{positionId:p.id,reason:'exit_depth_or_minimum'});
        }
      }else{
        const reason=sign*(px-p.stop)<=0?'stop':now>=p.openedAt+POLICY.holdHours*HOUR?'time':!p.tp1Done&&sign*(px-p.tp1)>=0?'tp1':p.tp1Done&&sign*(px-p.tp2)>=0?'tp2':null;
        if(reason)emit(a,'exit_trigger',now,{positionId:p.id,reason});
      }
    }
    for(const s of a.signals.filter(s=>s.coin===b.coin&&s.status==='pending')){
      const p=s.executionPlan,sign=d(p.side),exitPx=p.side==='L'?b.bids[0].px:b.asks[0].px;
      if(sign*(input.markPx-p.stop)<=0||sign*(input.markPx-p.tp1)>=0||sign*(exitPx-p.stop)<=0){emit(a,'status',now,{signalId:s.id,status:'unfilled',reason:'stop_or_target_before_entry'});continue;}
      if(s.pending){
        if(later(b,s.pending,now)){
          const f=depth(b,p.side==='L'?'buy':'sell',p.qty,POLICY.slippageBps,p.entry);if(!f)continue;
          try{emit(a,'entry_fill',now,{signalId:s.id,qty:p.qty,price:f.price,rawPrice:f.raw});}catch(error){emit(a,'status',now,{signalId:s.id,status:'unfilled',reason:'entry_risk_or_capital_limit'});}
        }
      }else if(b.time>p.book.time&&b.receivedAt>s.createdAt&&sign*((p.side==='L'?b.asks[0].px:b.bids[0].px)-p.entry)<=0)emit(a,'entry_trigger',now,{signalId:s.id});
    }
    return a.events.slice(before);
  }
  function onBook(a,book,now){return onObservation(a,{book,markPx:(book.bids[0].px+book.asks[0].px)/2,oraclePx:(book.bids[0].px+book.asks[0].px)/2,contextReceivedAt:book.receivedAt,basis:'observed_quote_proxy'},now);}
  function applyFunding(a,row,oracle,now){
    tick(a,now);if(!row||typeof row.coin!=='string'||!['number','string'].includes(typeof row.fundingRate)||String(row.fundingRate).trim()===''||!finite(Number(row.fundingRate))||!Number.isSafeInteger(Number(row.time))||Number(row.time)%HOUR!==0||Number(row.time)>now)return false;
    if(!oracle||!positive(oracle.price)||!finite(oracle.time)||oracle.kind!=='near_boundary_observation'||Math.abs(oracle.time-Number(row.time))>POLICY.oracleWindowMs||oracle.time>now)return false;
    const observedAt=row.observedAt??now,historyRawTime=row.historyRawTime??Number(row.time);if(!Number.isSafeInteger(historyRawTime)||Math.abs(historyRawTime-Number(row.time))>5000||!finite(observedAt)||observedAt<Math.max(Number(row.time),historyRawTime)||observedAt>now)return false;
    let applied=false;for(const u of Object.values(a.unresolvedFunding).filter(u=>u.coin===row.coin&&u.time===Number(row.time))){emit(a,'funding_estimate',now,{key:u.key,rate:Number(row.fundingRate),historyTime:Number(row.time),historyRawTime,observedAt,oracle:clone(oracle)});applied=true;}return applied;
  }
  function summary(a,now){
    tick(a,now);let unrealized=0,grossExposure=0;const stale=[],missing=[];
    for(const p of active(a)){
      const b=a.books[p.coin],f=b&&depth(b,p.side==='L'?'sell':'buy',p.remaining,POLICY.slippageBps);
      if(!b||now-b.receivedAt>POLICY.maxGapMs)stale.push(p.coin);
      if(!f)missing.push(p.coin);else{unrealized+=d(p.side)*p.remaining*(f.price-p.entryPx)-p.remaining*f.price*POLICY.takerFee;grossExposure+=p.remaining*f.price;}
    }
    if(stale.length||missing.length)unrealized=null;
    const equity=unrealized===null?null:a.cash+unrealized,unknown=Object.values(a.unresolvedFunding),closed=a.positions.filter(p=>p.closedAt!==undefined);
    const outcomes=a.signals.map(s=>{
      const p=s.positionId&&a.positions.find(p=>p.id===s.positionId),unresolved=p?unknown.filter(u=>u.positionId===p.id).length:0,reasons=[...s.invalidReasons],fundingEstimated=Boolean(p&&Object.values(a.fundingRows).some(r=>r.positionId===p.id));if(unresolved)reasons.push('funding_unknown');if(fundingEstimated)reasons.push('funding_estimated');
      const net=p?p.gross-p.fees+p.funding:null,provisional=reasons.length>0||Boolean(p?.remaining);return {signalId:s.id,coin:s.coin,side:s.side,status:unresolved&&s.status==='closed'?'funding_unknown':s.status,createdAt:s.createdAt,openedAt:p?.openedAt??null,closedAt:p?.closedAt??null,reason:s.reason||a.fills.filter(f=>f.positionId===p?.id&&f.type==='exit').at(-1)?.reason||null,fees:p?.fees??0,gross:p?.gross??0,funding:p?.funding??0,fundingStatus:unresolved?'unresolved':fundingEstimated?'estimated':'no_payment_due',netStatus:provisional?'provisional':'observed',net,netR:p?net/s.executionPlan.estimatedLoss:null,provisional,reasons,fundingEstimated};
    });
    const eligible=outcomes.filter(o=>o.status==='closed'&&!o.provisional),wins=eligible.filter(o=>o.net>0).length;
    const reasons=[...new Set(outcomes.flatMap(o=>o.reasons))];if(stale.length)reasons.push('stale_valuation');if(missing.length)reasons.push('missing_depth');
    const knownNet=equity===null?null:equity-a.initial;
    return {equity,net:unknown.length?null:knownNet,knownNet,netStatus:unknown.length?'funding_unknown':Object.keys(a.fundingRows).length?'estimated_funding':'observed_paper',realized:a.cash-a.initial,unrealized,gross:a.gross,fees:a.fees,funding:a.funding,fundingEstimated:Object.keys(a.fundingRows).length>0,fundingUnknown:unknown.length,closed:closed.length,closedConfirmed:eligible.length,closedProvisional:closed.length-eligible.length,wins,winRate:eligible.length?wins/eligible.length:null,drawdown:a.maxDrawdown,grossExposure,outcomes,quality:{incomplete:reasons.length>0,reasons,unresolvedFunding:unknown.length,staleValuations:stale,missingDepthValuations:missing,pending:true,coverage:'Observed mark triggers; delayed hypothetical all-or-none L2 fills. Intraperiod paths and actual queue fills are unknown. Funding amounts always estimated.'}};
  }
  function exportAccount(a){return JSON.stringify({version:VERSION,events:a.events});}
  function importAccount(json,now){
    assert(typeof json==='string'&&json.length<=50000000,'Invalid/oversized ledger JSON');const source=JSON.parse(json);safe(source);
    assert(source.version===VERSION&&Object.keys(source).sort().join(',')==='events,version'&&Array.isArray(source.events)&&source.events.length>0&&source.events.length<250000,'Unsupported ledger schema/version');
    const a=blank();for(const e of source.events){assert(Object.keys(e).sort().join(',')==='data,seq,time,type'&&e.seq===a.events.length+1&&typeof e.type==='string'&&Number.isSafeInteger(e.time)&&e.time>=a.lastTime,'Invalid ledger event ordering');reduce(a,e);a.events.push(freeze(clone(e)));}
    assert(now>=a.lastTime,'Imported ledger is from the future');tick(a,now);return a;
  }
  return {VERSION,POLICY,createAccount,register,onObservation,onBook,tick,markGap,blockPending,applyFunding,summary,signalId,exportAccount,importAccount,depth,candidateEngine:()=>paperFactory(C,true)};
});
