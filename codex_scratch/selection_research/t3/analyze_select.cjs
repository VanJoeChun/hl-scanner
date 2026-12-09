/* T3 전진 평가 도구. 입력: hl-select-data-001 의 latest.json. 읽기 전용, 네트워크·주문 없음.
   verdict001 = PREREG_SELECT_001 판정(보존), verdict002 = PREREG_SELECT_002 (select-eval-002) A 선별 효과 / B 수익성.
   사용: node analyze_select.cjs latest.json [--md] */
'use strict';
const D1=864e5;
const EVAL_VERSION='select-eval-002';
const RULE=Object.freeze({evalVersion:EVAL_VERSION,effectiveFrom:'2026-12-08T17:30:00Z',minDays:60,minRecs:100,minSideForCheck:20,iters:10000,seed:20261208,
  hyps:['h1','h2','h3'],arms:['current','candidate'],ci:0.95,ciBonf:1-0.05/6,randPct:0.975,randPctBonf:1-0.025/6});
const statusOf=(rec,h)=>{const d=rec.decision||{};const x=(d.features&&d.features[h])||d[h]||(d.hypotheses&&d.hypotheses[h]);const s=x&&x.status;return s==='skip'||s==='enter'?s:'unknown'};
const tieOf=(rec,h)=>{const d=rec.decision||{};const x=(d.features&&d.features[h])||d[h]||{};return statusOf(rec,h)==='skip'&&Number.isFinite(x.currentValue)&&x.currentValue===x.threshold};
const armOf=(rec,a)=>{const o=rec.outcome&&rec.outcome[a];return o&&o.readyForAnalysis&&Number.isFinite(o.evaluationNetR)?o.evaluationNetR:null};
const dayOf=r=>Math.floor(r.decision.recommendationAt/D1);
const sum=v=>v.reduce((x,y)=>x+y,0),mean=v=>v.length?sum(v)/v.length:null;
function rng(seed){let s=seed%2147483647;if(s<=0)s+=2147483646;return ()=>{s=(s*16807)%2147483647;return (s-1)/2147483646}}
function quant(sorted,p){return sorted[Math.min(sorted.length-1,Math.max(0,Math.floor(p*sorted.length)))]}
function bootstrapDays(groups,stat,level,iters=RULE.iters,seed=RULE.seed){const n=groups.length;if(!n)return null;const r=rng(seed),m=[];
  for(let i=0;i<iters;i++){const rows=[];for(let j=0;j<n;j++)rows.push(groups[Math.floor(r()*n)]);const v=stat(rows);if(Number.isFinite(v))m.push(v)}
  if(!m.length)return null;m.sort((a,b)=>a-b);const a=(1-level)/2;return {level,lo:quant(m,a),hi:quant(m,1-a)}}
function byDay(rows){const m=new Map();for(const r of rows){const d=dayOf(r);if(!m.has(d))m.set(d,[]);m.get(d).push(r)}return [...m.values()]}
// 001 지표 (Δ, 날짜 묶음 Δ 부트스트랩)
function evaluateOne(recs,h,a,filt=()=>true){
  const pool=recs.filter(filt),usable=pool.filter(r=>armOf(r,a)!==null),dec=usable.filter(r=>statusOf(r,h)!=='unknown');
  const sk=dec.filter(r=>statusOf(r,h)==='skip'),kp=dec.filter(r=>statusOf(r,h)==='enter'),R=r=>armOf(r,a);
  const G=byDay(dec),dayDelta=g=>-sum(g.filter(r=>statusOf(r,h)==='skip').map(R));
  const statDelta=gs=>mean(gs.map(dayDelta));
  return {recs:pool.length,pendingOrInvalidOutcome:pool.length-usable.length,unknown:usable.length-dec.length,decided:dec.length,coverage:usable.length?dec.length/usable.length:null,skipped:sk.length,
    tieSkipped:sk.filter(r=>tieOf(r,h)).length,allEnteredMeanR:mean(dec.map(R)),keptMeanR:mean(kp.map(R)),skippedMeanR:mean(sk.map(R)),
    avoidedLoss:-sum(sk.map(R).filter(x=>x<0)),missedProfit:sum(sk.map(R).filter(x=>x>0)),delta:-sum(sk.map(R)),deltaPerRec:dec.length?-sum(sk.map(R))/dec.length:null,
    recDays:G.length,deltaPerDay:statDelta(G),ci95:bootstrapDays(G,statDelta,RULE.ci),ciBonf:bootstrapDays(G,statDelta,RULE.ciBonf)};
}
function verdict001(res){const reasons=[];
  for(const a of RULE.arms){const x=res[a];
    if(x.all.recDays<RULE.minDays)reasons.push(a+': 추천일 '+x.all.recDays+' < '+RULE.minDays);
    if(x.all.decided<RULE.minRecs)reasons.push(a+': 판단 가능한 추천 '+x.all.decided+' < '+RULE.minRecs);
    if(!(x.all.ci95&&x.all.ci95.lo>0))reasons.push(a+': 날짜 묶음 Δ 95% 하한 ≤ 0 또는 계산 불가');
    if(!(x.all.ciBonf&&x.all.ciBonf.lo>0))reasons.push(a+': 보정 구간 하한 ≤ 0 또는 계산 불가');
    if(!(x.all.delta>0))reasons.push(a+': Δ ≤ 0');
    for(const s of ['L','S'])if(x[s].decided>=RULE.minSideForCheck&&!(x[s].delta>=0))reasons.push(a+' '+s+': Δ 음수');}
  return {adopt:reasons.length===0,reasons}}
// 002 무작위 대조: scope 'period'(기간 전체·방향별) 또는 'daySide'(추천일×방향별)
function randomControl(dec,h,a,scope,iters=RULE.iters,seed=RULE.seed){
  const R=r=>armOf(r,a),key=r=>scope==='daySide'?dayOf(r)+'|'+r.decision.side:r.decision.side;
  const cells=new Map();for(const r of dec){const k=key(r);if(!cells.has(k))cells.set(k,{rows:[],k:0});const c=cells.get(k);c.rows.push(R(r));if(statusOf(r,h)==='skip')c.k++}
  const actual=-sum(dec.filter(r=>statusOf(r,h)==='skip').map(R));const rnd=rng(seed),sims=new Float64Array(iters);
  const C=[...cells.values()].filter(c=>c.k>0);
  for(let i=0;i<iters;i++){let d=0;for(const c of C){const arr=c.rows.slice();for(let j=0;j<c.k;j++){const q=j+Math.floor(rnd()*(arr.length-j));const t=arr[j];arr[j]=arr[q];arr[q]=t;d-=arr[j]}}sims[i]=d}
  sims.sort();let below=0;for(const v of sims)if(v<actual)below++;
  return {scope,actualDelta:actual,median:quant(sims,0.5),p2_5:quant(sims,0.025),p97_5:quant(sims,0.975),percentile:below/iters};
}
function selection002(dec,h,a){
  const R=r=>armOf(r,a),G=byDay(dec);
  const diff=gs=>{const rows=gs.flat(),kp=rows.filter(r=>statusOf(r,h)==='enter').map(R),sk=rows.filter(r=>statusOf(r,h)==='skip').map(R);return kp.length&&sk.length?mean(kp)-mean(sk):NaN};
  const keptMean=gs=>{const v=gs.flat().filter(r=>statusOf(r,h)==='enter').map(R);return v.length?mean(v):NaN};
  return {randomPeriod:randomControl(dec,h,a,'period'),randomDaySide:randomControl(dec,h,a,'daySide'),
    keptMinusSkipped:diff(G),keptMinusSkipped95:bootstrapDays(G,diff,RULE.ci),keptMinusSkippedBonf:bootstrapDays(G,diff,RULE.ciBonf),
    keptMeanR:keptMean(G),keptMean95:bootstrapDays(G,keptMean,RULE.ci),keptMeanBonf:bootstrapDays(G,keptMean,RULE.ciBonf),
    allEnteredMeanR:mean(dec.map(R)),noTradeR:0};
}
function analyze(latest){
  const primary=(latest.recommendations||[]).filter(r=>r.decision&&r.decision.primaryEligible===true);
  const paired=primary.filter(r=>armOf(r,'current')!==null&&armOf(r,'candidate')!==null);
  const out={evalVersion:EVAL_VERSION,rule:RULE,protocolId:latest.protocolId||null,updatedAt:latest.updatedAt||null,primaryRecommendations:primary.length,pairedRecommendations:paired.length,
    results001:{},verdict001:{},results002:{},verdict002:{}};
  for(const h of RULE.hyps){
    // 001: 손절별 전체 집합 (보존)
    out.results001[h]={};for(const a of RULE.arms)out.results001[h][a]={all:evaluateOne(primary,h,a),L:evaluateOne(primary,h,a,r=>r.decision.side==='L'),S:evaluateOne(primary,h,a,r=>r.decision.side==='S')};
    out.verdict001[h]=verdict001(out.results001[h]);
    // 002: 대표 비교 = 두 손절 결과가 모두 있는 같은 키
    const dec=paired.filter(r=>statusOf(r,h)!=='unknown');out.results002[h]={decided:dec.length,unknown:paired.length-dec.length};
    const base={};for(const a of RULE.arms)base[a]={all:evaluateOne(paired,h,a),L:evaluateOne(paired,h,a,r=>r.decision.side==='L'),S:evaluateOne(paired,h,a,r=>r.decision.side==='S'),selection:dec.length?selection002(dec,h,a):null};
    out.results002[h].arms=base;
    const A=[],B=[];const v1=verdict001(base);if(!v1.adopt)A.push(...v1.reasons.map(s=>'001 조건(동일 키 집합): '+s));
    for(const a of RULE.arms){const s=base[a].selection;if(!s){A.push(a+': 판단 가능한 표본 없음');B.push(a+': 표본 없음');continue}
      for(const rc of [s.randomPeriod,s.randomDaySide]){if(!(rc.percentile>RULE.randPct))A.push(a+': 무작위 대조('+rc.scope+') 백분위 '+rc.percentile.toFixed(3)+' ≤ 0.975');else if(!(rc.percentile>RULE.randPctBonf))A.push(a+': 무작위 대조('+rc.scope+') 보정 백분위 미달')}
      if(!(s.keptMinusSkipped95&&s.keptMinusSkipped95.lo>0))A.push(a+': 유지−건너뜀 95% 하한 ≤ 0');else if(!(s.keptMinusSkippedBonf&&s.keptMinusSkippedBonf.lo>0))A.push(a+': 유지−건너뜀 보정 하한 ≤ 0');
      if(!(s.keptMean95&&s.keptMean95.lo>0))B.push(a+': 유지 추천 평균R 95% 하한 ≤ 0 (거래 안 함 0R보다 낫다는 근거 없음)');else if(!(s.keptMeanBonf&&s.keptMeanBonf.lo>0))B.push(a+': 유지 추천 평균R 보정 하한 ≤ 0');}
    out.verdict002[h]={selectionEffect:A.length===0,profitability:B.length===0,label:A.length?'선별 효과 미확인':B.length?'선별 효과 확인 · 손실 축소만(실전 근거 아님)':'선별 효과·수익성 모두 확인(기본 추천 변경은 사용자 별도 결정)',selectionReasons:A,profitabilityReasons:B};
  }
  return out;
}
function markdown(r){const f=x=>x===null||x===undefined||!Number.isFinite(x)?'—':(Math.abs(x)>=100?x.toFixed(0):x.toFixed(3));const ci=c=>c?f(c.lo)+'~'+f(c.hi):'—';
  const L=['# 추천 선별 전진 평가 ('+(r.protocolId||'?')+', '+r.evalVersion+')','','주 표본 '+r.primaryRecommendations+'개 · 두 손절 결과가 모두 있는 같은 키 '+r.pairedRecommendations+'개 · 갱신 '+(r.updatedAt?new Date(r.updatedAt).toISOString():'—'),'',
    '## 002 대표 비교 (같은 키 집합)','','| 가설 | 손절 | 판단 | 건너뜀(동률) | 전부 진입 R | 유지 R (95%) | 건너뜀 R | 유지−건너뜀 (95%) | 무작위 백분위 기간/날짜×방향 | Δ | 피한 손실 | 놓친 수익 | 롱 Δ | 숏 Δ |','|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for(const h in r.results002)for(const a in r.results002[h].arms){const x=r.results002[h].arms[a],s=x.selection;
    L.push('| '+h.toUpperCase()+' | '+a+' | '+x.all.decided+' | '+x.all.skipped+'('+x.all.tieSkipped+') | '+f(x.all.allEnteredMeanR)+' | '+f(s&&s.keptMeanR)+' ('+ci(s&&s.keptMean95)+') | '+f(x.all.skippedMeanR)+' | '+f(s&&s.keptMinusSkipped)+' ('+ci(s&&s.keptMinusSkipped95)+') | '+(s?f(s.randomPeriod.percentile)+' / '+f(s.randomDaySide.percentile):'—')+' | '+f(x.all.delta)+' | '+f(x.all.avoidedLoss)+' | '+f(x.all.missedProfit)+' | '+f(x.L.delta)+' | '+f(x.S.delta)+' |')}
  L.push('','## 판정 002 (A 선별 효과 / B 수익성 분리)');for(const h in r.verdict002){const v=r.verdict002[h];L.push('- '+h.toUpperCase()+': **'+v.label+'**'+(v.selectionReasons.length?' — A: '+v.selectionReasons.join('; '):'')+(v.profitabilityReasons.length?' — B: '+v.profitabilityReasons.join('; '):''))}
  L.push('','## 판정 001 (보존)');for(const h in r.verdict001)L.push('- '+h.toUpperCase()+': '+(r.verdict001[h].adopt?'001 조건 충족':'미충족 — '+r.verdict001[h].reasons.join('; ')));
  return L.join('\n')}
module.exports={EVAL_VERSION,RULE,statusOf,armOf,bootstrapDays,evaluateOne,randomControl,selection002,analyze,markdown};
if(require.main===module){const fs=require('fs');const [file,flag]=process.argv.slice(2);if(!file){console.log('사용법: node analyze_select.cjs latest.json [--md]');process.exit(1)}
  const r=analyze(JSON.parse(fs.readFileSync(file,'utf8')));console.log(flag==='--md'?markdown(r):JSON.stringify(r,null,1));}
