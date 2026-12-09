/* PREREG_SELECT_003 평가. 입력: observer 분 기록 폴더 + T1(hl-select-data-001) latest.json (v4 추천·결과 연결).
   판정 구조는 SELECT002(t3/analyze_select.cjs 함수 재사용), 보정 수준은 003(98.75%, 무작위 백분위 0.99375). 읽기 전용.
   사용: node evaluate_h4.cjs --minutes-dir PATH --latest T1_latest.json --deployed ISO [--round 1|2] [--now ISO] */
'use strict';
const fs=require('fs'),path=require('path'),zlib=require('zlib');const T3=require('../selection_research/t3/analyze_select.cjs');
const F=require('./flow_core.cjs');
const MIN=6e4,D1=864e5,WIN=60*MIN,EDGE=2*MIN;
const LEVEL={ci:0.9875,randPct:0.99375,minRecs:100,minDays:60,minSide:30,maturityMs:48*36e5};
const stamp=x=>Number.isSafeInteger(x)&&x>=0;
function mergeMinute(old,row){
  const out=old||{merged:true,coin:row.coin,m:row.m,segments:new Map(),maxWrittenAt:0,precise:false,conflict:false};
  if(row.schema!==F.POLICY.evidenceSchema||!Array.isArray(row.segments)){out.legacy=true;return out}
  if(!stamp(row.writtenAt)||!stamp(row.m)||row.m%MIN){out.conflict=true;return out}out.precise=true;out.maxWrittenAt=Math.max(out.maxWrittenAt,row.writtenAt);
  for(const seg of row.segments){const s=seg.session;if(!s||typeof s.id!=='string'||!s.id||!stamp(s.start)||s.end!==null&&(!stamp(s.end)||s.end<s.start)||!Array.isArray(seg.flowEvents)||!Array.isArray(seg.ctxSamples)||!Array.isArray(seg.heartbeats)){out.conflict=true;continue}
    let dst=out.segments.get(s.id);if(!dst){dst={session:{...s},flow:new Map(),ctx:new Map(),heartbeats:new Set()};out.segments.set(s.id,dst)}
    if(dst.session.start!==s.start||dst.session.end!==null&&s.end!==null&&dst.session.end!==s.end)out.conflict=true;if(dst.session.end===null&&s.end!==null)dst.session.end=s.end;
    for(const e of seg.flowEvents){if(!Array.isArray(e)||e.length!==5||!stamp(e[0])||!stamp(e[1])||Math.floor(e[0]/MIN)*MIN!==row.m||e[0]>e[1]+1000||e[0]<s.start||e[1]<s.start||!Number.isFinite(e[2])||!Number.isFinite(e[3])||e[2]<0||e[3]<0||!Number.isSafeInteger(e[4])||e[4]<1){out.conflict=true;continue}
      const k=e[0]+'|'+e[1],prev=dst.flow.get(k);if(!prev){dst.flow.set(k,e.slice());continue}
      if(e.slice(2).every((v,i)=>v>=prev[i+2]))dst.flow.set(k,e.slice());else if(!e.slice(2).every((v,i)=>v<=prev[i+2]))out.conflict=true;
    }
    for(const sample of seg.ctxSamples){if(!Array.isArray(sample)||sample.length!==3||!stamp(sample[0])||Math.floor(sample[0]/MIN)*MIN!==row.m||!Number.isFinite(sample[1])||!Number.isFinite(sample[2])||sample[1]<=0||sample[2]<=0){out.conflict=true;continue}const key=sample[0],prev=dst.ctx.get(key);if(prev&&(prev[1]!==sample[1]||prev[2]!==sample[2]))out.conflict=true;else dst.ctx.set(key,sample.slice())}
    for(const at of seg.heartbeats){if(!stamp(at)||Math.floor(at/MIN)*MIN!==row.m||at<s.start)out.conflict=true;else dst.heartbeats.add(at)}
  }
  return out;
}
function loadMinutes(dir){const by=new Map();if(!fs.existsSync(dir))return by;for(const day of fs.readdirSync(dir).sort())for(const f of fs.readdirSync(path.join(dir,day)).sort()){
  if(!f.endsWith('.jsonl.gz'))continue;const txt=zlib.gunzipSync(fs.readFileSync(path.join(dir,day,f))).toString();for(const line of txt.split('\n')){if(!line)continue;const r=JSON.parse(line);if(typeof r.coin!=='string'||!stamp(r.m)||r.m%MIN)throw Error('invalid minute evidence row');if(!by.has(r.coin))by.set(r.coin,new Map());const m=by.get(r.coin);m.set(r.m,mergeMinute(m.get(r.m),r))}}return by}
function h4FromMinutes(by,coin,t,d){const M=by.get(coin);if(!M)return {status:'unknown',reason:'coin_not_observed'};if(!stamp(t)||![1,-1].includes(d))return {status:'unknown',reason:'invalid_decision_clock_or_side'};const a=t-WIN,normalized=new Map();
  for(let m=Math.floor(a/MIN)*MIN;m<t;m+=MIN){const raw=M.get(m);if(!raw)return {status:'unknown',reason:'window_not_fully_covered'};const r=raw.merged?raw:mergeMinute(null,raw);normalized.set(m,r);if(r.conflict)return {status:'unknown',reason:'conflicting_minute_evidence'};if(!r.precise)return {status:'unknown',reason:'precise_receipt_evidence_missing'};if(r.maxWrittenAt<Math.min(t,m+MIN))return {status:'unknown',reason:'minute_snapshot_precedes_cutoff'}}
  for(let m=Math.floor((a-EDGE)/MIN)*MIN;m<Math.floor(a/MIN)*MIN;m+=MIN){const raw=M.get(m);if(raw)normalized.set(m,raw.merged?raw:mergeMinute(null,raw))}
  const c={coin,sessions:[],buckets:new Map(),ctx:[]},sessions=new Map();
  for(const [m,row] of normalized)for(const [id,seg] of row.segments){let s=sessions.get(id);if(!s){s={...seg.session,messages:[],silences:[],lastMsgAt:seg.session.start};sessions.set(id,s)}else{if(s.start!==seg.session.start||s.end!==null&&seg.session.end!==null&&s.end!==seg.session.end)return {status:'unknown',reason:'conflicting_session_evidence'};if(s.end===null&&seg.session.end!==null)s.end=seg.session.end}
    s.messages.push(...seg.heartbeats);for(const e of seg.flow.values()){if(!c.buckets.has(m))c.buckets.set(m,{groups:new Map()});c.buckets.get(m).groups.set(id+'|'+e[0]+'|'+e[1],{sessionId:id,event:e})}for(const sample of seg.ctx.values())c.ctx.push({sessionId:id,at:sample[0],oi:sample[1],mark:sample[2]})}
  c.sessions=[...sessions.values()].sort((x,y)=>x.start-y.start||x.id.localeCompare(y.id));for(const s of c.sessions)s.messages=[...new Set(s.messages)].sort((x,y)=>x-y);c.ctx.sort((x,y)=>x.at-y.at);
  const coveredSessions=c.sessions.filter(s=>F.covered({...c,sessions:[s]},a,t).ok);if(coveredSessions.length>1)return {status:'unknown',reason:'ambiguous_parallel_sessions'};
  const result=F.h4(c,t,d);return result.features?{status:result.status,...result.features,r:result.features.r,o:result.features.o,f:result.features.f,trades:result.features.trades}:result;
}
function attach(latest,by,deployedAt){const recs=(latest.recommendations||[]).filter(r=>r.decision&&r.decision.primaryEligible===true&&r.decision.recommendationAt>=deployedAt);
  return recs.map(r=>{const d=r.decision,x=h4FromMinutes(by,d.coin,d.recommendationAt,d.side==='L'?1:-1);return {...r,decision:{...d,features:{...(d.features||{}),h4:x}}}})}
function evaluate(recs,{deployedAt,round=1,now=Date.now()}){
  const cutoff=deployedAt+(round===1?90:180)*D1,runAfter=cutoff+LEVEL.maturityMs;const used=recs.filter(r=>r.decision.recommendationAt<cutoff);
  const paired=used.filter(r=>T3.armOf(r,'current')!==null&&T3.armOf(r,'candidate')!==null),dec=paired.filter(r=>T3.statusOf(r,'h4')!=='unknown');
  const out={prereg:'PREREG_SELECT_003.md',round,cutoff:new Date(cutoff).toISOString(),runAfter:new Date(runAfter).toISOString(),counts:{recs:used.length,paired:paired.length,decided:dec.length,unknown:paired.length-dec.length,
    unknownReasons:paired.filter(r=>T3.statusOf(r,'h4')==='unknown').reduce((m,r)=>{const k=r.decision.features.h4.reason;m[k]=(m[k]||0)+1;return m},{}),days:new Set(dec.map(r=>Math.floor(r.decision.recommendationAt/D1))).size}};
  if(now<runAfter){out.status='too_early_not_matured';return out}
  if(dec.length<LEVEL.minRecs||out.counts.days<LEVEL.minDays){out.status='insufficient_sample';return out}
  const res={},A=[],B=[];for(const arm of ['current','candidate']){const one=T3.evaluateOne(paired,'h4',arm),R=x=>T3.armOf(x,arm),G=(()=>{const m=new Map();for(const x of dec){const k=Math.floor(x.decision.recommendationAt/D1);if(!m.has(k))m.set(k,[]);m.get(k).push(x)}return [...m.values()]})();
    const diff=gs=>{const rows=gs.flat(),k=rows.filter(x=>T3.statusOf(x,'h4')==='enter').map(R),s=rows.filter(x=>T3.statusOf(x,'h4')==='skip').map(R);return k.length&&s.length?k.reduce((a,b)=>a+b,0)/k.length-s.reduce((a,b)=>a+b,0)/s.length:NaN};
    const kept=gs=>{const v=gs.flat().filter(x=>T3.statusOf(x,'h4')==='enter').map(R);return v.length?v.reduce((a,b)=>a+b,0)/v.length:NaN};
    const rp=T3.randomControl(dec,'h4',arm,'period'),rd=T3.randomControl(dec,'h4',arm,'daySide'),dci=T3.bootstrapDays(G,diff,LEVEL.ci),kci=T3.bootstrapDays(G,kept,LEVEL.ci);
    res[arm]={...one,randomPeriod:rp,randomDaySide:rd,keptMinusSkippedCI:dci,keptMeanCI:kci};
    if(!(one.delta>0))A.push(arm+': Δ ≤ 0');for(const rc of [rp,rd])if(!(rc.percentile>=LEVEL.randPct))A.push(arm+': 무작위('+rc.scope+') '+rc.percentile.toFixed(4));
    if(!(dci&&dci.lo>0))A.push(arm+': 유지−건너뜀 98.75% 하한 ≤ 0');if(!(kci&&kci.lo>0))B.push(arm+': 유지 평균R 98.75% 하한 ≤ 0');
    for(const s of ['L','S']){const sub=dec.filter(x=>x.decision.side===s);if(sub.length>=LEVEL.minSide){const e=T3.evaluateOne(sub,'h4',arm);if(!(e.delta>=0))A.push(arm+' '+s+': Δ 음수')}}}
  out.results=res;out.selectionEffect=!A.length;out.profitability=!B.length;out.status=!A.length&&!B.length?'both_confirmed':!A.length?'selection_only_loss_reduction':'not_confirmed';out.reasons={A,B};return out}
module.exports={LEVEL,loadMinutes,h4FromMinutes,attach,evaluate,mergeMinute};
if(require.main===module){const a={};const v=process.argv.slice(2);for(let i=0;i<v.length;i+=2)a[v[i].slice(2)]=v[i+1];
  const by=loadMinutes(a['minutes-dir']),dep=Date.parse(a.deployed),recs=attach(JSON.parse(fs.readFileSync(a.latest,'utf8')),by,dep);
  console.log(JSON.stringify(evaluate(recs,{deployedAt:dep,round:+(a.round||1),now:a.now?Date.parse(a.now):Date.now()}),null,1))}
