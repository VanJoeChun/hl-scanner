'use strict';
// Read-only verification of the new public branch. Never dispatches a workflow or writes a remote file.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),R=require('./runner.cjs');
const tag=process.argv[2];if(!['first','restore'].includes(tag))throw Error('Use first or restore');
const api=(endpoint,extra=[])=>JSON.parse(execFileSync('gh',['api',endpoint,...extra],{encoding:'utf8',maxBuffer:30*1024*1024}));
const repo='repos/VanJoeChun/hl-scanner',branch='hl-select-data-001';
const ref=process.argv[3]||branch;if(!/^[A-Za-z0-9._-]+$/.test(ref))throw Error('Invalid data ref');
const read=name=>api(repo+'/contents/'+name+'?ref='+ref,['-H','Accept: application/vnd.github.raw+json']);
const state=read('state.json'),latest=read('latest.json');
const scanner=fs.existsSync(path.resolve(__dirname,'../../hl_scanner/v4/core.js'))?path.resolve(__dirname,'../../hl_scanner/v4'):path.resolve(__dirname,'../../v4');
R.validateState(state,R.sourceHashes(scanner));
if(!state.checksum||latest.revision!==state.revision)throw Error('State/latest revision or checksum mismatch');
for(const r of state.recommendations){
  if(!state.outcomeJoins[r.key])throw Error('Missing outcome join');
  if(r.decision.features.h3.status!=='unknown'&&state.observations.length<2)throw Error('False OI history');
}
const evidence={verifiedUTC:new Date().toISOString(),tag,dataRef:ref,runId:latest.runId,revision:state.revision,sourceHashesMatch:true,checksumValid:true,primaryRecommendations:latest.primaryRecommendations,referenceRecommendations:latest.referenceRecommendations,oiRuns:latest.oiRuns,processedArchives:latest.processedArchives,backlog:latest.backlog,errors:latest.errors,warnings:latest.warnings,oldDataHead:api(repo+'/branches/hl-v4-candle-data-001').commit.sha,newDataHead:api(repo+'/commits/'+ref).sha,decisionHashes:Object.fromEntries(state.recommendations.map(r=>[r.key,r.decisionSha256])),source:latest.v4Source};
if(tag==='restore'){
  const first=JSON.parse(fs.readFileSync(path.join(__dirname,'REMOTE_FIRST.json'),'utf8'));
  if(evidence.revision<=first.revision||evidence.oiRuns<=first.oiRuns)throw Error('Checkpoint did not advance');
  for(const [key,hash] of Object.entries(first.decisionHashes))if(evidence.decisionHashes[key]!==hash)throw Error('Original decision changed during restore');
  evidence.preservedFirstDecisions=true;
}
const file=path.join(__dirname,'REMOTE_'+tag.toUpperCase()+'.json');fs.writeFileSync(file,JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(evidence,null,2));
