'use strict';
// Exact existing observed-L2 paper engines; no exchange account or order API.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const defaultScanner=path.resolve(__dirname,'../../hl_scanner/v6');
const scanner=process.env.HL_COMPARE_SCANNER_DIR?path.resolve(process.env.HL_COMPARE_SCANNER_DIR):fs.existsSync(defaultScanner)?defaultScanner:path.resolve(__dirname,'../../v6-source');
const C=require(path.join(scanner,'core.js')),P=require(path.join(scanner,'paper.js')),X=require(path.join(scanner,'comparison.js')),T=require(path.join(scanner,'timing.js'));
const SCHEMA='hl-v4-v6-forward-001',MINUTE=60000,QUARTER=900000,HOUR=3600000,MODELS=['v4','v6'];
const PROTOCOL=Object.freeze({id:SCHEMA,mode:'common_opportunity_observed_L2_shadow',opportunity:'first recorded decision in each UTC 15m slot; duplicate slot never opens another trade',v4:'original six gates and proximity ranking',v6:'market timing veto and ready-first ranking ONLY; no browser manual-stop cooldown',serverRisk:'no trading account or browser manual-stop synchronization; manual cooldown is NOT evaluated',primary:{stopAtr:.75,holdHours:8},secondary:{stopAtr:1.5,holdHours:24},entry:'shared next-minute expiry and 30s maximum; fresh observed opposing L2 then later observation after >=1500ms',capital:'independent 200 USDC shadow per chosen recommendation; overlapping results are NOT a funded portfolio',fees:.00045,slippageBps:2,funding:'actual historical rates; near-boundary observed oracle proxy, amount estimated; unknown never zero',gaps:'pending entry cancelled; open positions permanently contaminated; no retrospective fill',ordersEnabled:false});
const clone=x=>JSON.parse(JSON.stringify(x)),assert=(ok,msg)=>{if(!ok)throw Error(msg);},stamp=x=>Number.isSafeInteger(x)&&x>=0;
function canonical(x){
  if(x===null||typeof x==='string'||typeof x==='boolean')return JSON.stringify(x);
  if(typeof x==='number'){assert(Number.isFinite(x),'Non-finite model value');return JSON.stringify(x);}
  assert(x&&typeof x==='object','Non-JSON model value');
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
}
const digest=x=>crypto.createHash('sha256').update(canonical(x)).digest('hex');
function hashes(value){assert(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length>0&&Object.values(value).every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/i.test(x)),'Invalid source hashes');return clone(value);}
function protectedState(s){return {schema:s.schema,protocol:s.protocol,sourceHashes:s.sourceHashes,createdAt:s.createdAt,modelTime:s.modelTime,opportunities:s.opportunities,comparisons:s.comparisons,finalized:s.finalized};}
function seal(s){s.modelChecksum=digest(protectedState(s));s.modelDirty=false;return s;}
function dirty(s){s.modelDirty=true;return s;}
function createState(sourceHashes,now){assert(stamp(now),'Explicit model creation time required');return seal({schema:SCHEMA,protocol:clone(PROTOCOL),sourceHashes:hashes(sourceHashes),createdAt:now,modelTime:now,revision:0,lastRunAt:null,cache:{},opportunities:[],comparisons:{v4:X.create(now),v6:X.create(now)},finalized:{v4:{},v6:{}}});}
function time(s,now){assert(s?.schema===SCHEMA&&stamp(now)&&now>=s.modelTime,'Explicit monotonic model time required');for(const model of MODELS)X.tick(s.comparisons[model],now);s.modelTime=now;}
function selected(scan,model){return model==='v4'?(scan.baselineSelected??null):(Object.hasOwn(scan,'candidateSelected')?scan.candidateSelected:scan.selected)??null;}
function selectedEvidence(candidate){
  if(!candidate)return null;const p=candidate.plan||candidate;
  return {coin:p.coin,side:p.side,completedTimes:clone(p.signal?.closedTimes||{}),completedTimesHash:digest(p.signal?.closedTimes||{}),signalHash:digest(p.signal||{}),timingEvidenceHash:digest(candidate.timing??null),minuteCutoff:stamp(p.signal?.asOf)?Math.floor(p.signal.asOf/MINUTE)*MINUTE-1:null,timingExpiresAt:p.signal?.timingExpiresAt??null};
}
function disposition(scan,model,candidate){
  const explicit=scan[model==='v4'?'baselineStatus':'candidateStatus']??scan[model+'Status'];
  if(explicit==='unavailable'||explicit==='unknown'||explicit==='error')return {status:'unavailable',reasons:['model_selection_unavailable']};
  if(candidate)return {status:'selected',reasons:[]};
  if(explicit==='wait'||explicit==='no_selection')return {status:'wait',reasons:[scan.errors?.length||scan.primaryEligible===false?'known_veto_in_observed_basket_incomplete_scope':'fully_checked_no_selection']};
  if(/failed|cancelled|refresh_required|error|partial/.test(scan.status||'')||scan.errors?.length)return {status:'unavailable',reasons:['scan_incomplete_or_failed']};
  const timingUnknown=model==='v6'&&scan.candidates?.some(c=>c?.timing?.status==='unknown');
  return timingUnknown?{status:'unavailable',reasons:['timing_evidence_unknown']}:{status:'wait',reasons:['fully_checked_no_selection']};
}
function validateChoicePlan(candidate,scan,model){
  const p=candidate.plan||candidate,s=p.signal;
  assert(p.valid===true&&s&&stamp(s.asOf)&&stamp(s.timingExpiresAt)&&s.timingExpiresAt===(Math.floor(s.asOf/MINUTE)+1)*MINUTE&&p.expiresAt<=s.timingExpiresAt,'Chosen plan lacks shared one-minute entry expiry');
  assert(p.settings?.stopAtr===.75&&p.settings?.holdHours===8&&p.settings?.capital===200&&p.settings?.riskPct===.5&&p.settings?.maxLeverage===1,'Chosen primary plan differs from fixed paper policy');
  assert(s.asOf<=scan.decisionAt&&Math.floor(s.asOf/MINUTE)===Math.floor(scan.decisionAt/MINUTE),'Selection timing cutoff differs from decision minute');
  if(model==='v6'){
    const t=candidate.timing;
    assert(t?.model===T.POLICY.id&&t.status==='eligible'&&t.coin===p.coin&&t.side===p.side&&t.asOf===s.asOf,'Chosen v6 recommendation lacks linked eligible timing evidence');
    const checked=T.assess({coin:p.coin,side:p.side,coinRows:t.evidence?.coin?.rows,btcRows:t.evidence?.btc?.rows,quarterRows:t.evidence?.confirmation?.rows,asOf:t.asOf,now:scan.decisionAt,risk:{available:true,blockedSides:[],until:{L:null,S:null}}});
    assert(checked.status==='eligible','Chosen v6 recommendation timing evidence does not replay');
  }
}
function register(s,input,now){
  assert(input&&typeof input==='object','Completed scan required');const scan=clone(input);
  assert(typeof scan.id==='string'&&scan.id&&stamp(scan.asOf)&&stamp(scan.decisionAt)&&stamp(scan.finishedAt)&&scan.asOf<=scan.decisionAt&&scan.decisionAt<=scan.finishedAt&&scan.finishedAt<=now,'Invalid scan decision chronology');
  const slotStart=Math.floor(scan.decisionAt/QUARTER)*QUARTER,id=PROTOCOL.id+'|'+slotStart,old=s.opportunities.find(o=>o.id===id);
  if(old){time(s,now);dirty(s);return old;}
  const candidates=Object.fromEntries(MODELS.map(m=>[m,selected(scan,m)]));
  for(const m of MODELS)if(candidates[m])validateChoicePlan(candidates[m],scan,m);
  if(candidates.v4&&candidates.v6)assert((candidates.v4.plan||candidates.v4).signal.timingExpiresAt===(candidates.v6.plan||candidates.v6).signal.timingExpiresAt,'Chosen models do not share entry expiry');
  time(s,now);
  const opportunity={id,scanId:scan.id,slotStart,asOf:scan.asOf,decisionAt:scan.decisionAt,finishedAt:scan.finishedAt,registeredAt:now,timingCutoff:Math.floor(scan.decisionAt/MINUTE)*MINUTE-1,scanHash:digest(scan),scan,choices:{}};
  for(const model of MODELS){
    const candidate=candidates[model],choice=disposition(scan,model,candidate),evidence=selectedEvidence(candidate);let pair=null,reusedPair=false;
    if(choice.status==='selected'){
      const pairId=P.signalId(candidate);reusedPair=Boolean(s.finalized[model][pairId])||s.comparisons[model].pairs.some(p=>p.id===pairId);
      pair=s.finalized[model][pairId]?{id:pairId}:X.register(s.comparisons[model],candidate,scan.id,now);
    }
    opportunity.choices[model]={...choice,pairId:pair?.id??null,reusedPair,evidence};
  }
  s.opportunities.push(opportunity);seal(s);return opportunity;
}
function observe(s,input,now){time(s,now);for(const model of MODELS)X.observe(s.comparisons[model],input,now);dirty(s);return s;}
function tick(s,now){time(s,now);dirty(s);return s;}
function markGap(s,reason,now,coin=null){assert(typeof reason==='string'&&reason.length>0,'Gap reason required');assert(coin===null||typeof coin==='string'&&coin.length>0,'Invalid gap coin');time(s,now);for(const model of MODELS)X.markGap(s.comparisons[model],reason,now,coin);dirty(s);return s;}
function activeCoins(s){return [...new Set(MODELS.flatMap(m=>X.activeCoins(s.comparisons[m])))].sort();}
function fundingNeeds(s){return MODELS.flatMap(model=>X.accounts(s.comparisons[model]).flatMap(x=>Object.values(x.account.unresolvedFunding).map(due=>({model,arm:x.key,pairId:x.pair.id,...clone(due)}))));}
function applyFunding(s,row,oracleSample,now){
  time(s,now);let applied=0;
  const rawTime=Number(row?.historyRawTime??row?.time),boundary=Math.round(Number(row?.time)/HOUR)*HOUR;
  const valid=row&&typeof row.coin==='string'&&['string','number'].includes(typeof row.fundingRate)&&String(row.fundingRate).trim()!==''&&Number.isFinite(Number(row.fundingRate))&&stamp(rawTime)&&stamp(boundary)&&Math.abs(rawTime-boundary)<=5000&&boundary<=now&&(!oracleSample?.coin||oracleSample.coin===row.coin)&&(!oracleSample?.hour||oracleSample.hour===boundary);
  if(valid){const before=fundingNeeds(s).length,payment={...clone(row),time:boundary,historyRawTime:rawTime,observedAt:row.observedAt??now};for(const model of MODELS)X.applyFunding(s.comparisons[model],payment,oracleSample,now);applied=before-fundingNeeds(s).length;}
  dirty(s);return applied;
}
function blankArm(status,reasons){const wait=status==='wait';return {status,net:wait?0:null,netR:wait?0:null,knownRealizedNet:wait?0:null,fees:wait?0:null,funding:wait?0:null,fundingUnknown:0,provisional:!wait,eligibleForComparison:wait,strictObservedEligible:wait,modelEstimatedFunding:false,noFill:wait,reasons:clone(reasons),quality:wait?[]:['selection_unavailable']};}
function armResult(pair,key,outcome){
  const account=pair[key];if(!account)return {...blankArm('plan_invalid',[pair[key+'Error']||'plan_invalid']),stopAtr:key==='baseline'?.75:1.5,holdHours:key==='baseline'?8:24};
  const unknown=Object.keys(account.unresolvedFunding).length,signal=account.signals[0],noFill=account.positions.length===0,quality=outcome.quality||[],terminal=['closed','unfilled','skipped'].includes(outcome.status),provisional=!terminal||outcome.netStatus==='provisional'||quality.length>0||unknown>0;
  const strictObservedEligible=terminal&&!provisional,known=outcome.net??(noFill?0:null),available=terminal&&!unknown&&!quality.some(r=>r!=='funding_estimated'),modelEstimatedFunding=quality.includes('funding_estimated');
  // The registered comparison uses estimated funding amounts explicitly. Such a
  // modeled result remains provisional, while a separate strict flag prevents
  // describing its cash flow as an observed settlement. Missing evidence or a
  // path gap is never a zero-return opportunity.
  const eligible=available&&Number.isFinite(noFill?0:outcome.netR);
  return {...clone(outcome),status:unknown&&outcome.status==='closed'?'funding_unknown':outcome.status,net:available?(known??0):null,netR:available?(noFill?0:outcome.netR):null,knownRealizedNet:known,fundingUnknown:unknown,provisional,eligibleForComparison:eligible,strictObservedEligible,modelEstimatedFunding,noFill,entryExpiry:signal.expiresAt,reasons:[...new Set([...(quality||[]),...(outcome.reason?[outcome.reason]:[])])],quality:clone(quality)};
}
function results(s,now){
  time(s,now);const snapshots=Object.fromEntries(MODELS.map(m=>[m,new Map(X.snapshot(s.comparisons[m],now).pairs.map(p=>[p.id,p]))]));
  const rows=s.opportunities.map(o=>({opportunityId:o.id,scanId:o.scanId,slotStart:o.slotStart,asOf:o.asOf,decisionAt:o.decisionAt,timingCutoff:o.timingCutoff,...Object.fromEntries(MODELS.map(model=>{
    const choice=o.choices[model];
    if(choice.status!=='selected')return [model,{choice:choice.status,status:choice.status,pairId:null,reusedPair:false,evidence:clone(choice.evidence),primary:blankArm(choice.status,choice.reasons),secondary:blankArm(choice.status,choice.reasons)}];
    const pair=s.comparisons[model].pairs.find(p=>p.id===choice.pairId),snapshot=snapshots[model].get(choice.pairId);
    const finalized=s.finalized[model][choice.pairId];assert(pair&&snapshot||finalized,'Selected comparison pair missing');
    if(finalized)return [model,{choice:'selected',status:finalized.summary.primary.status,pairId:choice.pairId,reusedPair:choice.reusedPair,coin:finalized.summary.coin,side:finalized.summary.side,evidence:clone(choice.evidence),primary:clone(finalized.summary.primary),secondary:clone(finalized.summary.secondary),archive:clone(finalized.archive)}];
    return [model,{choice:'selected',status:snapshot.baseline.status,pairId:pair.id,reusedPair:choice.reusedPair,coin:pair.coin,side:pair.side,evidence:clone(choice.evidence),primary:armResult(pair,'baseline',snapshot.baseline),secondary:armResult(pair,'candidate',snapshot.candidate)}];
  }))}));
  const scans=new Map(s.opportunities.map(o=>[o.id,o.scan]));
  for(const row of rows){
    const scan=scans.get(row.opportunityId);
    row.primaryEligible=scan.primaryEligible!==false&&!(scan.errors?.length);
    if(!row.primaryEligible)for(const model of MODELS)for(const arm of ['primary','secondary']){
      const result=row[model][arm];result.eligibleForComparison=false;result.strictObservedEligible=false;result.provisional=true;
      result.quality=[...new Set([...result.quality,'scan_incomplete'])];result.reasons=[...new Set([...result.reasons,'scan_incomplete'])];
    }
  }
  dirty(s);return rows;
}
function summarize(s,now){
  const rows=results(s,now),models={};
  for(const model of MODELS){
    const selected=rows.filter(r=>r[model].choice==='selected'),unique=new Map(selected.map(r=>[r[model].pairId,r[model]])),counts=arm=>{const values=[...unique.values()].map(x=>x[arm]);return {states:values.reduce((a,x)=>(a[x.status]=(a[x.status]||0)+1,a),{}),observedClosed:values.filter(x=>x.status==='closed'&&x.strictObservedEligible).length,modelUsableClosed:values.filter(x=>x.status==='closed'&&x.eligibleForComparison).length,modelEstimatedClosed:values.filter(x=>x.status==='closed'&&x.eligibleForComparison&&x.modelEstimatedFunding).length,provisionalClosed:values.filter(x=>['closed','funding_unknown'].includes(x.status)&&x.provisional).length,fundingUnknown:values.reduce((a,x)=>a+x.fundingUnknown,0),winRate:null};};
    models[model]={selected: selected.length,wait:rows.filter(r=>r[model].choice==='wait').length,unavailable:rows.filter(r=>r[model].choice==='unavailable').length,reusedPairs:selected.filter(r=>r[model].reusedPair).length,uniqueRecommendations:unique.size,primary:counts('primary'),secondary:counts('secondary')};
  }
  return {schema:SCHEMA,asOf:now,opportunities:rows.length,models,primaryComparableOpportunities:rows.filter(r=>!r.v4.reusedPair&&!r.v6.reusedPair&&r.v4.primary.eligibleForComparison&&r.v6.primary.eligibleForComparison).length,secondaryComparableOpportunities:rows.filter(r=>!r.v4.reusedPair&&!r.v6.reusedPair&&r.v4.secondary.eligibleForComparison&&r.v6.secondary.eligibleForComparison).length,strictObservedComparableOpportunities:rows.filter(r=>!r.v4.reusedPair&&!r.v6.reusedPair&&r.v4.primary.strictObservedEligible&&r.v6.primary.strictObservedEligible).length,winRate:null,cagr:null,sharpe:null,performanceClaim:false,limits:['Independent overlapping recommendation shadows are not a funded portfolio.','v6 market-timing only; browser manual-stop cooldown is not synchronized or evaluated.','WAIT is zero cash exposure; unavailable is unknown.','Observed gaps and unresolved funding exclude modeled comparison samples; resolved funding estimates remain explicitly provisional and have a separate strict-observed flag.']};
}
function compact(s,archivePair,now){
  assert(typeof archivePair==='function','Synchronous archive writer required');time(s,now);let count=0;
  for(const model of MODELS){
    const snapshots=new Map(X.snapshot(s.comparisons[model],now).pairs.map(p=>[p.id,p]));
    for(const pair of [...s.comparisons[model].pairs]){
      const terminal=['baseline','candidate'].every(key=>!pair[key]||Object.keys(pair[key].unresolvedFunding).length===0&&pair[key].positions.every(p=>p.remaining===0)&&pair[key].signals.every(p=>['closed','unfilled','skipped','observation_gap'].includes(p.status)));
      if(!terminal)continue;
      const snapshot=snapshots.get(pair.id),summary={id:pair.id,coin:pair.coin,side:pair.side,createdAt:pair.createdAt,primary:armResult(pair,'baseline',snapshot.baseline),secondary:armResult(pair,'candidate',snapshot.candidate)};
      const archive=archivePair({model,pair:clone(pair),summary:clone(summary),now});
      assert(archive&&typeof archive.path==='string'&&archive.path.length>0&&typeof archive.sha256==='string'&&/^[a-f0-9]{64}$/i.test(archive.sha256),'Archive writer did not confirm an immutable archive');
      s.finalized[model][pair.id]={pairId:pair.id,finalizedAt:now,sourceHash:digest(pair.source),summary,summaryHash:digest(summary),archive:clone(archive)};
      s.comparisons[model].pairs=s.comparisons[model].pairs.filter(p=>p.id!==pair.id);count++;
    }
  }
  dirty(s);return count;
}
function validateState(s,sourceHashes){
  assert(s&&s.schema===SCHEMA&&canonical(s.protocol)===canonical(PROTOCOL),'Unsupported model schema/protocol');
  assert(canonical(hashes(s.sourceHashes))===canonical(hashes(sourceHashes)),'Model source hashes changed; use a new experiment');
  assert(stamp(s.createdAt)&&stamp(s.modelTime)&&s.createdAt<=s.modelTime&&Array.isArray(s.opportunities)&&s.comparisons&&s.finalized&&MODELS.every(m=>s.comparisons[m]&&s.finalized[m]&&typeof s.finalized[m]==='object'),'Invalid durable model state');
  assert(s.modelDirty!==true,'Model checkpoint not sealed; call seal before persistence');
  assert(typeof s.modelChecksum==='string'&&s.modelChecksum===digest(protectedState(s)),'Model checksum mismatch');
  const seen=new Set();
  for(const o of s.opportunities){
    assert(o&&stamp(o.slotStart)&&o.slotStart%QUARTER===0&&o.id===PROTOCOL.id+'|'+o.slotStart&&!seen.has(o.id)&&stamp(o.decisionAt)&&Math.floor(o.decisionAt/QUARTER)*QUARTER===o.slotStart&&stamp(o.registeredAt)&&o.registeredAt<=s.modelTime&&o.scanHash===digest(o.scan),'Invalid opportunity identity/evidence');seen.add(o.id);
    for(const model of MODELS){const choice=o.choices?.[model];assert(choice&&['selected','wait','unavailable'].includes(choice.status),'Invalid model choice');if(choice.status==='selected'){const pair=s.comparisons[model].pairs.find(p=>p.id===choice.pairId),finalized=s.finalized[model][choice.pairId],candidate=selected(o.scan,model);assert((pair||finalized)&&candidate&&P.signalId(candidate)===choice.pairId&&canonical(choice.evidence)===canonical(selectedEvidence(candidate)),'Opportunity comparison source mismatch');validateChoicePlan(candidate,o.scan,model);if(!choice.reusedPair)assert((pair?digest(pair.source):finalized.sourceHash)===digest(candidate),'First selected recommendation source changed');}else assert(choice.pairId===null,'Unselected opportunity contains a trade');}
  }
  for(const model of MODELS){const replayed=X.importState(X.exportState(s.comparisons[model]),s.modelTime);assert(canonical(replayed)===canonical(s.comparisons[model]),'Comparison projection does not match exact engine replay');const linked=new Set(s.opportunities.map(o=>o.choices[model].pairId).filter(Boolean));assert(s.comparisons[model].pairs.every(p=>linked.has(p.id)),'Unlinked comparison trade');for(const [id,f] of Object.entries(s.finalized[model])){assert(linked.has(id)&&!s.comparisons[model].pairs.some(p=>p.id===id)&&f.pairId===id&&f.summaryHash===digest(f.summary)&&typeof f.sourceHash==='string'&&f.sourceHash.length===64&&stamp(f.finalizedAt)&&f.finalizedAt<=s.modelTime&&f.archive&&typeof f.archive.path==='string'&&f.archive.path.length>0&&/^[a-f0-9]{64}$/i.test(f.archive.sha256),'Invalid finalized comparison summary/archive');}}
  return s;
}
module.exports={SCHEMA,PROTOCOL,createState,validateState,seal,register,observe,tick,markGap,activeCoins,fundingNeeds,applyFunding,results,summarize,compact};
