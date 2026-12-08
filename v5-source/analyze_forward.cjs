'use strict';
// Offline, replay-validated descriptive accounting. No network or exchange calls.
const fs=require('node:fs'),path=require('node:path'),P=require('./paper.js'),Comparison=require('./comparison.js');
const PROTOCOL='hl-forward-v5-A-001',finite=x=>typeof x==='number'&&Number.isFinite(x),sum=(rows,key)=>rows.reduce((n,r)=>n+(finite(r[key])?r[key]:0),0);
const assert=(ok,message)=>{if(!ok)throw Error(message);};
function group(rows){
  const closed=rows.filter(r=>r.closed),verified=closed.filter(r=>r.verified),filled=rows.filter(r=>r.filled);
  return {episodes:rows.length,filled:filled.length,noFill:rows.length-filled.length,closed:closed.length,verifiedClosed:verified.length,provisionalClosed:closed.length-verified.length,
    realizedGross:sum(rows,'gross'),feesPaid:sum(rows,'fees'),fundingCashflow:sum(rows,'funding'),knownRealizedNet:sum(filled,'net'),
    verifiedNet:sum(verified,'net'),verifiedNetRSum:sum(verified,'netR'),verifiedNetRMean:verified.length?sum(verified,'netR')/verified.length:null};
}
function analyzeComparison(raw,at){
  if(!raw)return null; // Old A exports remain valid; no retrospective shadow results.
  const snapshot=Comparison.snapshot(Comparison.importState(raw,at),at),pairs=snapshot.pairs;
  const matchedClosed=pairs.filter(p=>finite(p.baseline.closedAt)&&finite(p.candidate.closedAt));
  const clean=matchedClosed.filter(p=>!p.baseline.quality?.length&&!p.candidate.quality?.length&&finite(p.baseline.netR)&&finite(p.candidate.netR));
  return {...snapshot,counts:{pairs:pairs.length,matchedClosed:matchedClosed.length,cleanMatchedClosed:clean.length,provisionalMatchedClosed:matchedClosed.length-clean.length},
    cleanMeanDeltaR:clean.length?clean.reduce((n,p)=>n+p.candidate.netR-p.baseline.netR,0)/clean.length:null,
    interpretation:'같은 추천별 독립 200 USDC 그림자 실험입니다. 계좌 잔액·수익을 합산하지 않습니다. 두 조건 모두 종료하고 공백·펀딩 추정/누락이 없는 쌍만 평균 순R 차이에 포함합니다.'};
}
function analyze(data){
  const f=data?.forward||data;
  assert(f&&f.schema==='hl-forward-export-v1','지원하지 않는 관찰 내보내기 형식입니다.');
  assert(f.protocol?.id===PROTOCOL,'다른 사전 고정 정책의 자료입니다.');
  assert(Number.isSafeInteger(f.exportedAt)&&f.exportedAt>=0,'내보내기 시각이 필요합니다.');
  assert(f.account&&Array.isArray(f.account.events)&&Array.isArray(f.scans),'계좌 사건·전체 탐색 원장이 필요합니다.');
  // import/summary can append deterministic expiry/gap events, always at export time.
  const a=P.importAccount(JSON.stringify(f.account),f.exportedAt),s=P.summary(a,f.exportedAt);
  assert(a.initial===200,'200 USDC 고정 계좌가 아닙니다.');
  const expected=a.gross-a.fees+a.funding;
  assert(Math.abs(s.realized-expected)<1e-7,'실현 손익과 비용 원장이 일치하지 않습니다.');
  const signalMap=new Map(a.signals.map(x=>[x.id,x])),firstScan=new Map(),seen=new Set(),scanIds=new Set();
  const dispositions={no_selection:0,paused:0,busy:0,dedup:0,excluded:0,attached:0},exclusionReasons=Object.create(null);
  let candidateExclusions=0;
  const scans=f.scans.slice().sort((x,y)=>(x.paper?.recordedAt??x.record?.finishedAt??0)-(y.paper?.recordedAt??y.record?.finishedAt??0));
  for(const row of scans){
    assert(row&&typeof row.id==='string'&&!scanIds.has(row.id)&&row.record&&row.paper,'중복 또는 잘못된 탐색 행입니다.');scanIds.add(row.id);
    assert(row.id===row.record.id&&Number.isSafeInteger(row.record.finishedAt)&&Number.isSafeInteger(row.paper.recordedAt)&&row.record.finishedAt<=row.paper.recordedAt&&row.paper.recordedAt<=f.exportedAt,'탐색 식별자·시각이 원장과 맞지 않습니다.');
    const excluded=row.record.excluded||[];assert(Array.isArray(excluded),'후보 제외 목록 형식 오류');candidateExclusions+=excluded.length;
    for(const x of excluded){assert(Array.isArray(x.reasons)&&x.reasons.every(r=>typeof r==='string'),'후보 제외 사유 형식 오류');for(const reason of x.reasons)exclusionReasons[reason]=(exclusionReasons[reason]||0)+1;}
    const id=row.paper.episodeId,signal=id&&signalMap.get(id);
    if(id){
      assert(signal&&row.record.selected?.plan?.coin===signal.coin&&row.record.selected.plan.side===signal.side,'추천 사건 연결이 계좌 원장과 맞지 않습니다.');
      if(!firstScan.has(id))firstScan.set(id,row);
    }
    let category;
    if(!row.record.selected)category='no_selection';
    else if(row.paper.status==='observer_paused'&&!id)category='paused';
    else if(id&&seen.has(id))category='dedup';
    else if(signal?.reason==='capital_busy')category='busy';
    else if(!signal||['skipped','unfilled','observation_gap','rejected','blocked'].includes(row.paper.status))category='excluded';
    else category='attached';
    dispositions[category]++;if(id)seen.add(id);
  }
  const episodes=s.outcomes.map(o=>{
    const p=a.positions.find(p=>p.signalId===o.signalId),row=firstScan.get(o.signalId),rawRegime=row?.record.marketContext?.btcDaily?.regime;
    const closed=!!p&&finite(p.closedAt)&&p.remaining<=1e-9,verified=closed&&!o.provisional&&!o.fundingEstimated&&!o.reasons.length;
    return {id:o.signalId,coin:o.coin,side:o.side,btcDaily:['up','down','mixed'].includes(rawRegime)?rawRegime:'unknown',scanId:row?.id??null,
      status:o.status,reason:o.reason,reasons:o.reasons,filled:!!p,closed,verified,provisional:closed&&!verified,openedAt:p?.openedAt??null,closedAt:p?.closedAt??null,
      gross:o.gross,fees:o.fees,funding:o.funding,fundingStatus:o.fundingStatus,net:o.net,netR:o.netR};
  });
  const bySide={},byBtcDaily={};for(const side of ['L','S'])bySide[side]=group(episodes.filter(e=>e.side===side));
  for(const regime of ['up','down','mixed','unknown'])byBtcDaily[regime]=group(episodes.filter(e=>e.btcDaily===regime));
  const total=group(episodes),open=a.positions.filter(p=>p.remaining>1e-9),estimatedExitFees=open.map(p=>{
    const b=a.books[p.coin],fill=b&&P.depth(b,p.side==='L'?'sell':'buy',p.remaining,P.POLICY.slippageBps);return fill?p.remaining*fill.price*P.POLICY.takerFee:null;
  });
  return {schema:'hl-forward-analysis-v1',protocolId:PROTOCOL,asOf:f.exportedAt,verdict:'검증 대기',
    interpretation:'연속 관찰·비용 회계의 기술 통계입니다. 승률 추정·유의성·수익성 합격 판정을 하지 않습니다. 건수가 늘어도 자동 합격시키지 않습니다.',
    counts:{allScans:scans.length,scanDisposition:dispositions,candidateExclusions,candidateExclusionReasons:exclusionReasons,episodes:episodes.length,
      unlinkedEpisodes:episodes.filter(e=>!e.scanId).length,openPositions:open.length,verifiedClosed:total.verifiedClosed,provisionalClosed:total.provisionalClosed,
      sourceEvents:f.account.events.length,replayedEvents:a.events.length,gapEvents:a.events.filter(e=>e.type==='observation_gap').length,fundingEstimated:Object.keys(a.fundingRows).length,fundingMissing:Object.keys(a.unresolvedFunding).length},
    account:{initialCapital:a.initial,cash:a.cash,equity:s.equity,realizedGross:a.gross,feesPaid:a.fees,fundingCashflow:a.funding,knownRealizedNet:s.realized,
      estimatedUnrealizedNet:s.unrealized,knownTotalNet:s.knownNet,totalNet:s.net,netStatus:s.fundingUnknown?'funding_unknown':s.quality.reasons.some(r=>!['funding_estimated','funding_unknown'].includes(r))?'gap':s.netStatus,drawdown:s.drawdown,
      slippageEmbedded:a.slippageCost,estimatedExitFees:s.unrealized===null||estimatedExitFees.some(x=>x===null)?null:estimatedExitFees.reduce((n,x)=>n+x,0)},
    totals:total,bySide,byBtcDaily,episodes,comparison:analyzeComparison(f.comparison,f.exportedAt),quality:s.quality,storageStatus:f.storageStatus??null,
    limitations:['200 USDC 단일 계좌의 순서대로 실행한 결과이며 모든 후보의 가상 수익을 합산하지 않습니다.','미체결·관망·중복 탐색은 종료 거래의 분모에 넣지 않습니다.',
      '연속 관찰 종료는 추정 펀딩·미확정 펀딩·관찰 공백이 없는 종료만 포함합니다. 이것도 실제 거래 수익성 검증은 아닙니다.',
      '펀딩은 수취가 양수·지급이 음수입니다. 미확정 펀딩을 0으로 확정하지 않습니다.','스프레드·VWAP·추가 슬리피지는 체결가격에 포함돼 있으며 표시한 슬리피지 비용을 다시 차감하지 않습니다.',
      '롱/숏·BTC 일봉 국면은 첫 연결 탐색 시각의 설명용 그룹입니다. 필터의 우위·통계적 유의성을 뜻하지 않습니다.','평가 시각은 내보낸 시각으로 고정하며 이후 현재 시각의 자료를 사용하지 않습니다.']};
}
const fmt=x=>finite(x)?x.toFixed(4):'미확정';
function markdown(r){
  const c=r.counts,a=r.account,d=c.scanDisposition;
  const rows=(groups,label)=>Object.entries(groups).map(([key,x])=>`| ${label[key]||key} | ${x.episodes} | ${x.filled} | ${x.verifiedClosed} | ${x.provisionalClosed} | ${fmt(x.knownRealizedNet)} | ${fmt(x.verifiedNetRMean)} |`).join('\n');
  const table='| 그룹 | 추천 사건 | 체결 | 연속 종료 | 잠정 종료 | 관측 실현 순손익 | 연속 종료 평균 순R |\n|---|---:|---:|---:|---:|---:|---:|';
  const paired=r.comparison?`## 같은 추천의 두 설정 비교\n\n${r.comparison.interpretation}\n\n전체 ${r.comparison.counts.pairs}쌍 · 양쪽 종료 ${r.comparison.counts.matchedClosed}쌍 · 연속 관찰 종료 ${r.comparison.counts.cleanMatchedClosed}쌍 · 잠정 ${r.comparison.counts.provisionalMatchedClosed}쌍. 연속 관찰 종료 쌍의 후보−현행 평균 순R 차이: ${fmt(r.comparison.cleanMeanDeltaR)}.\n\n| 추천 | 현행 상태 | 현행 순R | 후보 상태 | 후보 순R |\n|---|---|---:|---|---:|\n${r.comparison.pairs.map(p=>`| ${String(p.coin).replace(/[|<>\r\n]/g,'')} ${p.side} | ${p.baseline.status} | ${fmt(p.baseline.netR)} | ${p.candidate.status} | ${fmt(p.candidate.netR)} |`).join('\n')}\n\n`:'구버전 내보내기에는 비교 원장이 없습니다. 과거 추천을 소급해 비교 체결을 만들지 않습니다.\n\n';
  return `# v4 미래 관찰 분석 · ${r.verdict}\n\n${new Date(r.asOf).toISOString()} 내보내기 시점 · 정책 ${r.protocolId}\n\n${r.interpretation}\n\n`+
    `초기 자금 **200 USDC**, 현재 평가자산 **${fmt(a.equity)} USDC**, 알려진 실현 순손익 **${fmt(a.knownRealizedNet)} USDC**입니다. 평가 순손익 상태는 \`${a.netStatus}\`이며 펀딩 누락·추정 또는 관찰 공백이 있으면 최종 확정 손익이 아닙니다.\n\n`+
    `전체 탐색 ${c.allScans}회: 관망 ${d.no_selection}, 관찰 정지 ${d.paused}, 기존 자금 사용 중 ${d.busy}, 중복 연결 ${d.dedup}, 제외 ${d.excluded}, 연결 ${d.attached}. 후보 제외 행 ${c.candidateExclusions}개, 추천 사건 ${c.episodes}개, 열린 포지션 ${c.openPositions}개입니다.\n\n`+
    `연속 관찰 종료 ${c.verifiedClosed}건 · 잠정 종료 ${c.provisionalClosed}건 · 관찰 공백 사건 ${c.gapEvents}건 · 금액 추정 펀딩 ${c.fundingEstimated}건 · 미확정 펀딩 ${c.fundingMissing}건. 종료 사례가 없거나 적으면 계속 **검증 대기**입니다.\n\n`+
    `실현 손익 회계: 총손익 ${fmt(a.realizedGross)} − 체결 수수료 ${fmt(a.feesPaid)} + 펀딩 수취−지급 ${fmt(a.fundingCashflow)} = 알려진 실현 순손익 ${fmt(a.knownRealizedNet)} USDC. 미실현 순손익 추정 ${fmt(a.estimatedUnrealizedNet)}, 전체 알려진 순손익 ${fmt(a.knownTotalNet)} USDC.\n\n`+
    `체결가격에 이미 반영한 추가 슬리피지 ${fmt(a.slippageEmbedded)} USDC, 열린 수량의 청산 수수료 추정 ${fmt(a.estimatedExitFees)} USDC입니다. 슬리피지를 다시 빼지 않습니다. 순R은 각 사건의 최초 실행 계획 손절위험 대비 순손익입니다.\n\n`+
    `## 롱·숏 기술 통계\n\n${table}\n${rows(r.bySide,{L:'롱',S:'숏'})}\n\n## BTC 일봉 국면 기술 통계\n\n${table}\n${rows(r.byBtcDaily,{up:'상승',down:'하락',mixed:'혼합',unknown:'자료 없음'})}\n\n`+
    paired+`${r.limitations.map(x=>'- '+x).join('\n')}\n`;
}
function writeReports(prefix,report){
  const paths=[path.resolve(prefix+'.json'),path.resolve(prefix+'.md')],created=[];
  for(const file of paths){try{fs.lstatSync(file);throw Error('기존 출력 파일을 덮어쓸 수 없습니다: '+file);}catch(e){if(e.code!=='ENOENT')throw e;}}
  try{
    // Exclusive creation also protects against a file appearing after the upfront check.
    for(const file of paths)created.push({file,fd:fs.openSync(file,'wx')});
    fs.writeFileSync(created[0].fd,JSON.stringify(report,null,2)+'\n');fs.writeFileSync(created[1].fd,markdown(report));
  }catch(e){for(const x of created){try{fs.closeSync(x.fd);}catch(ignored){}try{fs.unlinkSync(x.file);}catch(ignored){}}throw e;}
  for(const x of created)fs.closeSync(x.fd);return paths;
}
if(require.main===module){
  try{
    const args=process.argv.slice(2);assert(args.length===3&&args[1]==='--out','사용법: node analyze_forward.cjs INPUT.json --out OUTPUT_PREFIX');
    const report=analyze(JSON.parse(fs.readFileSync(args[0],'utf8'))),outputs=writeReports(args[2],report);console.log(outputs.join('\n'));
  }catch(e){console.error('분석 실패: '+e.message);process.exitCode=1;}
}
module.exports={analyze,markdown};
