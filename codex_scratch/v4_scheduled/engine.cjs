'use strict';
// This is a separate completed-15m-candle SHADOW model, never an execution engine.
const BAR=900000,HOUR=3600000,clone=x=>JSON.parse(JSON.stringify(x));
const numeric=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x));
const PROTOCOL=Object.freeze({id:'hl-v4-scheduled-candle-pair-001',mode:'completed_15m_OHLC_shadow',entry:'first two full bars AFTER recommendation receipt; adverse-adjusted limit touch',intrabar:'stop first; TP1 then new break-even stop before TP2',feeRate:.00045,slippageBps:2,capitalPerEpisode:200,riskPct:.5,ordersEnabled:false,funding:'actual historical rate times boundary candle OPEN proxy; amount estimated',capacity:'independent shadow pair per distinct recommendation; NOT a combined portfolio'});
function createState(){return {schema:1,protocol:PROTOCOL,revision:0,lastRunAt:null,sourceSha256:null,cache:{},keys:[],episodes:[]};}
function register(state,record,C){
  if(!record.selected)return null;
  const p=record.selected.plan,key=[p.coin,p.side,p.signal.closedAt].join('|');
  if(state.keys.includes(key))return null; // Identical completed-bar recommendation is not a new trade.
  const receivedAt=record.finishedAt,firstBar=(Math.floor(receivedAt/BAR)+1)*BAR;
  const candidate=C.buildPlan(p.signal,p.book,{...p.settings,stopAtr:1.5,holdHours:24},p.book.receivedAt);
  const make=(name,plan)=>({name,plan:clone(plan),status:plan.valid?'pending':'invalid_plan',reasons:clone(plan.reasons||[]),firstBar,expiresAt:firstBar+2*BAR,lastBar:firstBar-BAR,remaining:0,entryPx:null,openedAt:null,closedAt:null,stop:plan.stop,fees:0,gross:0,funding:0,fundingDues:[],fills:[],quality:['OHLC_model_not_observed_fills','intrabar_time_assumed_at_candle_close','funding_amount_proxy']});
  const episode={id:key,scanId:record.id,receivedAt,marketContext:clone(record.marketContext||null),coin:p.coin,side:p.side,arms:{current:make('0.75ATR / 8h',p),candidate:make('1.5ATR / 24h',candidate)}};
  state.keys.push(key);state.episodes.push(episode);return episode;
}
function funding(arm,rows){
  for(const due of arm.fundingDues){
    if(due.rate!==null)continue;
    const row=rows.find(x=>numeric(x.time)&&Number.isSafeInteger(Number(x.time))&&Math.abs(Number(x.time)-due.time)<=5000&&numeric(x.fundingRate));
    if(!row||!(due.oracleProxy>0))continue;
    due.rate=Number(row.fundingRate);due.historyRawTime=Number(row.time);
    due.amount=-(arm.plan.side==='L'?1:-1)*due.qty*due.oracleProxy*due.rate;
    arm.funding+=due.amount;
  }
}
function advance(episode,rows,asOf,fundingRows=[]){
  for(const arm of Object.values(episode.arms)){
    const p=arm.plan,d=p.side==='L'?1:-1,slip=(p.slippageBps??2)/10000,fee=p.feeRate??.00045;
    const exit=(qty,raw,bar,reason)=>{
      const price=raw*(1-d*slip);arm.gross+=d*qty*(price-arm.entryPx);arm.fees+=qty*price*fee;
      arm.remaining=Number(Math.max(0,arm.remaining-qty).toFixed(p.szDecimals));
      arm.fills.push({kind:'exit',reason,qty,rawPrice:raw,price,barTime:bar.t,assumedTime:bar.T+1});
      if(arm.remaining===0){arm.status='closed';arm.closedAt=bar.T+1;}else arm.status='partial';
    };
    if(['pending','open','partial'].includes(arm.status))for(const bar of rows){
      if(bar.t<arm.firstBar||bar.t<=arm.lastBar||bar.T>=asOf)continue;
      if(bar.t!==arm.lastBar+BAR){arm.quality.push('missing_candles');arm.reasons.push('Cannot infer path through missing 15m candles');break;}
      arm.lastBar=bar.t;
      let enteredThisBar=false,atOpenFilled=false;
      if(arm.status==='pending'){
        if(bar.t>=arm.expiresAt){arm.status='unfilled';arm.reasons.push('two_full_bar_entry_window_expired');break;}
        const limitRaw=p.entry/(1+d*slip),touched=d===1?bar.l<=limitRaw:bar.h>=limitRaw;
        if(!touched)continue;
        const price=d===1?Math.min(p.entry,bar.o*(1+slip)):Math.max(p.entry,bar.o*(1-slip));
        const capital=p.settings.capital??PROTOCOL.capitalPerEpisode,leverage=Math.min(1,p.settings.maxLeverage??1),rawEntry=price/(1+d*slip),instantExit=rawEntry*(1-d*slip),headroom=price*fee+Math.max(0,d*(price-instantExit))+instantExit*fee;
        const stopExecution=p.stop*(1-d*slip),actualPerUnitLoss=d*(price-stopExecution)+fee*(price+stopExecution)+(p.fundingPerUnit??0),riskBudget=p.riskBudget??capital*(p.settings.riskPct??PROTOCOL.riskPct)/100;
        if(d*(price-p.stop)<=0||!(actualPerUnitLoss>0)||p.qty*actualPerUnitLoss>riskBudget+1e-8||p.qty*(price+leverage*headroom)>capital*leverage+1e-8||Math.min(p.half*price,p.rest*price,p.half*p.stop,p.rest*p.stop,p.half*p.tp1,p.rest*p.tp2)<10){arm.status='unfilled';arm.reasons.push('actual_gap_fill_risk_leverage_or_split_minimum');break;}
        arm.riskAtFill=p.qty*actualPerUnitLoss;
        enteredThisBar=true;atOpenFilled=d===1?bar.o*(1+slip)<=p.entry:bar.o*(1-slip)>=p.entry;
        arm.entryPx=price;arm.remaining=p.qty;arm.openedAt=bar.T+1;arm.status='open';arm.fees=p.qty*price*fee;
        arm.fills.push({kind:'entry',qty:p.qty,rawPrice:price/(1+d*slip),price,barTime:bar.t,assumedTime:bar.T+1});
        arm.quality.push('entry_bar_path_ambiguous_stop_first');
      }
      if(!['open','partial'].includes(arm.status))break;
      const stopTouched=d===1?bar.l<=arm.stop:bar.h>=arm.stop;
      if(stopTouched){exit(arm.remaining,d===1?Math.min(arm.stop,bar.o):Math.max(arm.stop,bar.o),bar,'stop');break;}
      // A favorable extreme could have preceded an intrabar limit touch. Do not award it.
      if(enteredThisBar&&!atOpenFilled)continue;
      if(arm.status==='open'&&(d===1?bar.h>=p.tp1:bar.l<=p.tp1)){
        exit(p.half,p.tp1,bar,'tp1');arm.stop=p.breakEvenStop;
        // We cannot know whether a favorable extreme preceded a reversal inside this bar.
        if(arm.remaining&&(d===1?bar.l<=arm.stop:bar.h>=arm.stop)){exit(arm.remaining,arm.stop,bar,'break_even_stop_same_bar');break;}
      }
      if(arm.remaining&&(d===1?bar.h>=p.tp2:bar.l<=p.tp2)){exit(arm.remaining,p.tp2,bar,'tp2');break;}
      if(arm.remaining&&bar.T+1>=arm.openedAt+p.settings.holdHours*HOUR){exit(arm.remaining,bar.c,bar,'hold_limit');break;}
    }
    // Funding is owned immediately BEFORE the hourly boundary. An entry timestamped
    // exactly at the boundary is excluded; an exit exactly there is still charged.
    // Even a closed arm can have a final boundary settlement awaiting a later candle.
    if(arm.openedAt!==null){
      const end=arm.closedAt??arm.lastBar+BAR;
      for(let hour=(Math.floor(arm.openedAt/HOUR)+1)*HOUR;hour<=end;hour+=HOUR){
        if(!arm.fundingDues.some(x=>x.time===hour)){
          const qty=arm.fills.filter(f=>f.assumedTime<hour).reduce((sum,f)=>sum+(f.kind==='entry'?f.qty:-f.qty),0);
          if(qty>1e-10)arm.fundingDues.push({time:hour,qty,oracleProxy:null,proxy:'15m_boundary_open_NOT_settlement_oracle',rate:null,amount:null});
        }
      }
      for(const due of arm.fundingDues){if(due.oracleProxy!==null)continue;const proxy=rows.find(b=>b.t===due.time&&b.T<asOf);if(proxy)due.oracleProxy=proxy.o;}
    }
    funding(arm,fundingRows);
  }
  return episode;
}
function results(state){return state.episodes.map(e=>({id:e.id,scanId:e.scanId,coin:e.coin,side:e.side,receivedAt:e.receivedAt,marketContext:e.marketContext,...Object.fromEntries(Object.entries(e.arms).map(([k,a])=>{const unknown=a.fundingDues.filter(d=>d.rate===null).length,knownNetR=a.status==='closed'?(a.gross-a.fees+a.funding)/(a.riskAtFill??a.plan.estimatedLoss):null;return [k,{name:a.name,status:a.status,entry:a.plan.entry,stop:a.plan.stop,tp1:a.plan.tp1,tp2:a.plan.tp2,qty:a.plan.qty,openedAt:a.openedAt,closedAt:a.closedAt,remaining:a.remaining,gross:a.gross,fees:a.fees,funding:a.funding,fundingUnknown:unknown,knownRealizedNet:a.gross-a.fees+a.funding,knownNetR,netR:unknown?null:knownNetR,quality:[...new Set(a.quality)],provisional:true,reasons:a.reasons}];}))}));}
function validateState(s){
  const assert=(condition,message)=>{if(!condition)throw Error('Corrupt checkpoint: '+message);},near=(a,b)=>Math.abs(a-b)<=1e-7*Math.max(1,Math.abs(a),Math.abs(b));
  assert(s?.schema===1&&s.protocol?.id===PROTOCOL.id&&Number.isSafeInteger(s.revision)&&s.revision>=0&&s.cache&&typeof s.cache==='object'&&Array.isArray(s.keys)&&Array.isArray(s.episodes),'schema');
  assert(new Set(s.keys).size===s.keys.length&&s.keys.length===s.episodes.length&&new Set(s.episodes.map(e=>e.id)).size===s.episodes.length,'episode keys');
  for(const e of s.episodes){assert(s.keys.includes(e.id)&&typeof e.scanId==='string'&&['L','S'].includes(e.side)&&typeof e.coin==='string'&&Number.isSafeInteger(e.receivedAt)&&e.arms?.current&&e.arms?.candidate,'episode');
    for(const a of Object.values(e.arms)){
      assert(a.plan?.coin===e.coin&&a.plan.side===e.side&&['pending','open','partial','closed','unfilled','invalid_plan'].includes(a.status)&&Array.isArray(a.fills)&&Array.isArray(a.fundingDues)&&Array.isArray(a.quality)&&Array.isArray(a.reasons),'arm');
      assert([a.remaining,a.fees,a.gross,a.funding].every(Number.isFinite)&&a.remaining>=0&&a.fees>=0,'account numbers');
      assert(a.firstBar===(Math.floor(e.receivedAt/BAR)+1)*BAR&&a.expiresAt===a.firstBar+2*BAR&&Number.isSafeInteger(a.lastBar)&&a.lastBar>=a.firstBar-BAR&&a.lastBar% BAR===0,'bar chronology');
      let entered=0,exited=0,fees=0,gross=0,entryPx=null,last=-Infinity;
      for(const f of a.fills){assert(['entry','exit'].includes(f.kind)&&[f.qty,f.price,f.rawPrice].every(x=>Number.isFinite(x)&&x>0)&&Number.isSafeInteger(f.assumedTime)&&f.assumedTime===f.barTime+BAR&&f.barTime>=a.firstBar&&f.assumedTime>=last,'fill');last=f.assumedTime;fees+=f.qty*f.price*(a.plan.feeRate??PROTOCOL.feeRate);if(f.kind==='entry'){assert(entered===0,'multiple entries');entered=f.qty;entryPx=f.price;}else{assert(entered>0,'exit before entry');exited+=f.qty;gross+=(e.side==='L'?1:-1)*f.qty*(f.price-entryPx);}}
      assert(near(entered-exited,a.remaining)&&near(fees,a.fees)&&near(gross,a.gross),'fill projection');
      if(entered)assert(near(entryPx,a.entryPx)&&a.openedAt===a.fills[0].assumedTime,'entry projection');
      let fundingTotal=0;assert(new Set(a.fundingDues.map(d=>d.time)).size===a.fundingDues.length,'duplicate funding');
      for(const due of a.fundingDues){assert(Number.isSafeInteger(due.time)&&due.time%HOUR===0&&due.qty>0&&Number.isFinite(due.qty)&&(due.oracleProxy===null||due.oracleProxy>0&&Number.isFinite(due.oracleProxy)),'funding due');if(due.rate===null){assert(due.amount===null,'unknown funding amount');}else{assert(Number.isFinite(due.rate)&&due.oracleProxy>0&&Number.isFinite(due.amount)&&near(due.amount,-(e.side==='L'?1:-1)*due.qty*due.oracleProxy*due.rate),'funding amount');fundingTotal+=due.amount;}}
      assert(near(fundingTotal,a.funding),'funding projection');
    }
  }return s;
}
module.exports={BAR,HOUR,PROTOCOL,createState,register,advance,results,validateState};
