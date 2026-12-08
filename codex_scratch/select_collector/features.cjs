'use strict';
// Pure preregistered feature calculations. No network, account, order or file access.
const HOUR=3600000,DAY=24*HOUR;
const POLICY=Object.freeze({fundingWindowMs:30*DAY,fundingCount:720,hourNormalizationToleranceMs:5000,quantile:'nearest_rank_ceil_p_times_n',oiWindowMs:DAY,oiMaxGapMs:20*60000,currentMaxAgeMs:15000,oiBaseline:'linear_interpolation_between_prior_run_observations',statusLabels:{skip:'건너뜀',enter:'진입',unknown:'판단불가'}});
const numeric=x=>(typeof x==='number'||typeof x==='string'&&x.trim()!=='')&&Number.isFinite(Number(x))?Number(x):null;
const stamp=x=>Number.isSafeInteger(x)&&x>=0;
const result=(status,reason,evidence={})=>({status,label:POLICY.statusLabels[status],reason,...evidence});
function quantile(sorted,p){if(!sorted.length||!(p>0&&p<=1))throw Error('Invalid quantile input');return sorted[Math.ceil(p*sorted.length)-1];}
function fundingWindow({coin,recommendationAt,fundingRows,fundingObservedAt}){
  const evidence={windowStart:recommendationAt-POLICY.fundingWindowMs,windowEndExclusive:recommendationAt,requiredCount:POLICY.fundingCount,observedAt:stamp(fundingObservedAt)?fundingObservedAt:null,retrievedAfterRecommendation:stamp(fundingObservedAt)&&fundingObservedAt>recommendationAt,quantileMethod:POLICY.quantile,normalizationToleranceMs:POLICY.hourNormalizationToleranceMs,rows:[],excludedFutureRows:0,excludedOlderRows:0,duplicates:0,timeComplete:false,timeReason:null};
  if(!stamp(recommendationAt)||!Array.isArray(fundingRows)){evidence.timeReason='funding_history_unavailable';return evidence;}
  const hours=new Map();let invalid=null;
  for(const raw of fundingRows){
    if(!raw||typeof raw!=='object'){invalid='malformed_funding_history_row';continue;}
    const time=numeric(raw.time);
    if(!stamp(time)){invalid='invalid_funding_history_timestamp';continue;}
    if(time>=recommendationAt){evidence.excludedFutureRows++;continue;}
    if(time<evidence.windowStart){evidence.excludedOlderRows++;continue;}
    if(raw.coin!==undefined&&raw.coin!==coin){invalid='funding_history_coin_mismatch';continue;}
    const hour=Math.round(time/HOUR)*HOUR;
    if(Math.abs(hour-time)>POLICY.hourNormalizationToleranceMs){invalid='non_hourly_funding_history_timestamp';continue;}
    const row={time,hour,fundingRate:numeric(raw.fundingRate),premium:numeric(raw.premium)},old=hours.get(hour);
    if(old){
      evidence.duplicates++;
      if(old.time!==row.time||old.fundingRate!==row.fundingRate||old.premium!==row.premium)invalid='conflicting_hourly_funding_history';
    }else hours.set(hour,row);
  }
  evidence.rows=[...hours.values()].sort((a,b)=>a.hour-b.hour);evidence.count=evidence.rows.length;
  if(invalid)evidence.timeReason=invalid;
  else if(evidence.count!==POLICY.fundingCount)evidence.timeReason='incomplete_720_hour_history';
  else if(evidence.rows.some((r,i)=>i&&r.hour!==evidence.rows[i-1].hour+HOUR))evidence.timeReason='funding_history_gap';
  else evidence.timeComplete=true;
  return evidence;
}
function distributionDecision({side,value,field,history}){
  if(!['L','S'].includes(side))return result('unknown','invalid_recommendation_side');
  if(!history.timeComplete)return result('unknown',history.timeReason,{historyCount:history.count||0});
  const values=history.rows.map(r=>r[field]);
  if(values.some(x=>x===null))return result('unknown','missing_'+field+'_history',{historyCount:values.filter(x=>x!==null).length});
  if(value===null)return result('unknown','missing_current_'+field,{historyCount:values.length});
  const sorted=values.slice().sort((a,b)=>a-b),q20=quantile(sorted,.2),q80=quantile(sorted,.8),less=values.filter(x=>x<value).length,equal=values.filter(x=>x===value).length;
  // The fixed hypotheses compare the VALUE to quantile thresholds. Rank ties do
  // not change that comparison; preserve the entire percentile rank interval.
  const skip=side==='L'?value>=q80:value<=q20;
  return result(skip?'skip':'enter',skip?(side==='L'?'at_or_above_80th_percentile':'at_or_below_20th_percentile'):'outside_skip_region',{currentValue:value,historyCount:values.length,q20,q80,threshold:side==='L'?q80:q20,comparison:side==='L'?'>=':'<=',percentileRank:{strictBelow:100*less/values.length,atOrBelow:100*(less+equal)/values.length,midrank:100*(less+.5*equal)/values.length,equalCount:equal},quantileMethod:POLICY.quantile});
}
function oiChange({coin,recommendationAt,current,currentRunId,history}){
  const end=current?.receivedAt,oi=numeric(current?.openInterest),evidence={windowEnd:end??null,targetTime:stamp(end)?end-POLICY.oiWindowMs:null,windowMs:POLICY.oiWindowMs,maxGapMs:POLICY.oiMaxGapMs,method:POLICY.oiBaseline,baselineEstimated:true,usedCurrentRunHistory:false,sourceObservations:[]};
  if(!stamp(recommendationAt)||!stamp(end)||end>recommendationAt||recommendationAt-end>POLICY.currentMaxAgeMs||oi===null||oi<0)return result('unknown','current_oi_unavailable_or_stale',evidence);
  if(!Array.isArray(history)||typeof currentRunId!=='string'||!currentRunId)return result('unknown','prior_run_oi_history_unavailable',evidence);
  const target=end-POLICY.oiWindowMs,byTime=new Map();let invalid=null;
  for(const raw of history){
    if(raw?.coin!==coin)continue;
    if(raw.runId===currentRunId)continue;
    const at=raw.receivedAt;
    if(!stamp(at)){invalid='invalid_prior_oi_timestamp';continue;}
    // Only prior runs known BEFORE the current market snapshot may form the chain.
    if(at>=end||at>=recommendationAt)continue;
    if(at<target-POLICY.oiMaxGapMs)continue;
    if(typeof raw.runId!=='string'||!raw.runId){invalid='missing_prior_oi_run_id';continue;}
    const value=numeric(raw.openInterest);
    if(value===null||value<0){invalid='invalid_prior_oi_value';continue;}
    const point={runId:raw.runId,receivedAt:at,openInterest:value},old=byTime.get(at);
    if(old&&old.openInterest!==point.openInterest)invalid='conflicting_prior_oi_observation';
    else if(!old)byTime.set(at,point);
  }
  const points=[...byTime.values()].sort((a,b)=>a.receivedAt-b.receivedAt);evidence.priorObservationCount=points.length;
  if(invalid)return result('unknown',invalid,evidence);
  const before=points.filter(p=>p.receivedAt<=target).at(-1),after=points.find(p=>p.receivedAt>=target);
  if(!before||!after)return result('unknown','insufficient_24h_prior_oi_history',evidence);
  const chain=points.filter(p=>p.receivedAt>=before.receivedAt),full=[...chain,{runId:currentRunId,receivedAt:end,openInterest:oi}];
  evidence.sourceObservations=chain;evidence.maxObservedGapMs=full.reduce((m,p,i)=>i?Math.max(m,p.receivedAt-full[i-1].receivedAt):m,0);
  if(evidence.maxObservedGapMs>POLICY.oiMaxGapMs)return result('unknown','oi_observation_gap',evidence);
  const weight=after.receivedAt===before.receivedAt?0:(target-before.receivedAt)/(after.receivedAt-before.receivedAt),baseline=before.openInterest+weight*(after.openInterest-before.openInterest);
  if(!(baseline>0))return result('unknown','zero_24h_oi_baseline',evidence);
  const change=oi/baseline-1;
  Object.assign(evidence,{currentOI:oi,baselineOI:baseline,baselineBefore:before,baselineAfter:after,interpolationWeight:weight,change24h:change,baselineEstimated:before.receivedAt!==after.receivedAt});
  return result(change<=0?'skip':'enter',change<=0?'oi_24h_change_nonpositive':'oi_24h_change_positive',evidence);
}
function decide(input){
  const {coin,side,recommendationAt,current,fundingRows,fundingObservedAt,history,currentRunId}=input||{};
  const window=fundingWindow({coin,recommendationAt,fundingRows,fundingObservedAt});
  const validCurrent=current&&stamp(current.receivedAt)&&stamp(recommendationAt)&&current.receivedAt<=recommendationAt&&recommendationAt-current.receivedAt<=POLICY.currentMaxAgeMs;
  const h1=validCurrent?distributionDecision({side,value:numeric(current.funding),field:'fundingRate',history:window}):result('unknown','current_meta_unavailable_or_stale');
  const h2=validCurrent?distributionDecision({side,value:numeric(current.premium),field:'premium',history:window}):result('unknown','current_meta_unavailable_or_stale');
  const h3=oiChange({coin,recommendationAt,current,currentRunId,history});
  return {policy:POLICY,asOf:recommendationAt,coin,side,fundingEvidence:window,h1,h2,h3};
}
module.exports={POLICY,HOUR,DAY,numeric,quantile,fundingWindow,distributionDecision,oiChange,decide};
