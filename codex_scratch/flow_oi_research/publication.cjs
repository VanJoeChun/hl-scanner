'use strict';
// Publish only validated H4 observation files from a separate runtime directory.
// Git credentials stay in the runner's checkout mechanism; this code never reads them.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto'),cp=require('node:child_process');
const REPOSITORY='VanJoeChun/hl-scanner',REMOTE='https://github.com/'+REPOSITORY+'.git',BRANCH='hl-flow-oi-data-001',MARKER='.h4-data-branch.json',SOURCE_ROOT=path.resolve(__dirname,'../..');
const HOUR=3600000,MINUTE=60000,MAX_BYTES=50*1024*1024;
const assert=(x,m)=>{if(!x)throw Error(m);};
const inside=(p,root)=>p===root||p.startsWith(root+path.sep);
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function physical(file){let p=path.resolve(file),tail=[];while(!fs.existsSync(p)){tail.unshift(path.basename(p));const up=path.dirname(p);assert(up!==p,'h4_missing_filesystem_root');p=up;}return path.join(fs.realpathSync(p),...tail);}
function git(data,args){try{return cp.execFileSync('git',['-C',data,...args],{encoding:'utf8',timeout:45000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']}).trim();}catch{throw Error('h4_git_'+args[0]+'_failed');}}
function noLinks(file,root){const rel=path.relative(root,file);assert(rel!==''&&!rel.startsWith('..')&&!path.isAbsolute(rel),'h4_path_escape');let p=root;assert(fs.lstatSync(root).isDirectory()&&!fs.lstatSync(root).isSymbolicLink(),'h4_root_symlink_or_not_directory');for(const part of rel.split(path.sep)){p=path.join(p,part);if(fs.existsSync(p))assert(!fs.lstatSync(p).isSymbolicLink(),'h4_symlink_forbidden');}}
function locations(dataDir,runtimeDir){const data=path.resolve(dataDir),runtime=path.resolve(runtimeDir),pd=physical(data),pr=physical(runtime);assert(data!==runtime&&!inside(pd,pr)&&!inside(pr,pd),'h4_data_runtime_must_be_separate');assert(!inside(pr,physical(SOURCE_ROOT)),'h4_runtime_must_be_outside_source_checkout');assert(fs.existsSync(data),'h4_data_directory_missing');return {data,runtime};}
function allowed(rel){return rel===MARKER||rel==='latest.json'||/^runs\/[A-Za-z0-9._-]{1,120}\.json$/.test(rel)||/^minutes\/\d{4}-\d{2}-\d{2}\/\d{2}\.jsonl\.gz$/.test(rel);}
function checkData(data,gitFn=git){
  assert(physical(gitFn(data,['rev-parse','--show-toplevel']))===physical(data),'h4_data_is_not_a_git_worktree_root');
  assert([REMOTE,REMOTE.slice(0,-4)].includes(gitFn(data,['remote','get-url','origin'])),'h4_wrong_remote');
  const marker=path.join(data,MARKER);noLinks(marker,data);assert(fs.existsSync(marker),'h4_data_branch_marker_missing');
  const m=JSON.parse(fs.readFileSync(marker,'utf8'));assert(m.repository===REPOSITORY&&m.branch===BRANCH,'h4_wrong_data_branch_marker');
  const tracked=gitFn(data,['ls-files']).split('\n').filter(Boolean);assert(tracked.every(allowed),'h4_data_contains_non_observation_tracked_files');
}
function atomic(file,bytes,root){noLinks(file,root);fs.mkdirSync(path.dirname(file),{recursive:true});noLinks(file,root);const tmp=file+'.tmp-'+crypto.randomUUID();try{fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
function stable(file,root,{attempts=3}={}){noLinks(file,root);for(let i=0;i<attempts;i++){const a=fs.lstatSync(file);assert(a.isFile()&&a.size<=MAX_BYTES,'h4_file_not_regular_or_over_50MiB');const bytes=fs.readFileSync(file),b=fs.lstatSync(file);if(a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&bytes.length===b.size)return bytes;}throw Error('h4_runtime_file_changed_during_snapshot');}
function hourRel(at){const s=new Date(at).toISOString();return 'minutes/'+s.slice(0,10)+'/'+s.slice(11,13)+'.jsonl.gz';}
function rowCheck(r){assert(r&&typeof r.coin==='string'&&r.coin.length>0&&r.coin.length<=80&&!/[\r\n]/.test(r.coin)&&Number.isSafeInteger(r.m)&&r.m>=0&&r.m%MINUTE===0&&Number.isFinite(r.buy)&&r.buy>=0&&Number.isFinite(r.sell)&&r.sell>=0&&Number.isSafeInteger(r.n)&&r.n>=0&&typeof r.covered==='boolean','h4_invalid_minute_row');}
function validateMinutes(bytes,rel){assert(allowed(rel)&&rel.startsWith('minutes/'),'h4_invalid_minute_path');let txt;try{txt=zlib.gunzipSync(bytes,{maxOutputLength:200*1024*1024}).toString('utf8');}catch{throw Error('h4_incomplete_or_invalid_gzip');}let rows=0;for(const line of txt.split('\n'))if(line){const r=JSON.parse(line);rowCheck(r);assert(hourRel(r.m)===rel,'h4_minute_in_wrong_hour_file');rows++;}return rows;}
function minuteFiles(runtime){const dir=path.join(runtime,'minutes');if(!fs.existsSync(dir))return [];noLinks(dir,runtime);const files=[];for(const day of fs.readdirSync(dir)){assert(/^\d{4}-\d{2}-\d{2}$/.test(day),'h4_invalid_day_directory');const d=path.join(dir,day);noLinks(d,runtime);assert(fs.lstatSync(d).isDirectory(),'h4_day_not_directory');for(const name of fs.readdirSync(d)){assert(/^\d{2}\.jsonl\.gz$/.test(name)&&Number(name.slice(0,2))<24,'h4_invalid_hour_filename');files.push('minutes/'+day+'/'+name);}}return files.sort();}
function prepare({dataDir,runtimeDir,now=Date.now(),gitFn=git}={}){const {data,runtime}=locations(dataDir,runtimeDir);checkData(data,gitFn);if(!fs.existsSync(runtime))fs.mkdirSync(runtime,{recursive:true});assert(!fs.lstatSync(runtime).isSymbolicLink(),'h4_runtime_symlink');const copied=[];for(const rel of new Set([hourRel(now),hourRel(now-HOUR)])){const from=path.join(data,rel),to=path.join(runtime,rel);if(!fs.existsSync(from))continue;assert(!fs.existsSync(to),'h4_prepare_will_not_overwrite_runtime');const bytes=stable(from,data);validateMinutes(bytes,rel);atomic(to,bytes,runtime);copied.push(rel);}return {prepared:true,copied,branch:BRANCH};}
function publish({dataDir,runtimeDir,runId,sourceCommit,now=Date.now(),gitFn=git}={}){
  assert(typeof runId==='string'&&/^[A-Za-z0-9._-]{1,120}$/.test(runId),'h4_invalid_run_id');assert(typeof sourceCommit==='string'&&/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sourceCommit),'h4_invalid_source_commit');
  const {data,runtime}=locations(dataDir,runtimeDir);checkData(data,gitFn);assert(fs.existsSync(runtime),'h4_runtime_missing');
  // Validate every source byte before changing any data-worktree file.
  const copied=minuteFiles(runtime).map(rel=>{const bytes=stable(path.join(runtime,rel),runtime);return {rel,bytes,rows:validateMinutes(bytes,rel)};});
  const latestBytes=stable(path.join(runtime,'latest.json'),runtime),latest=JSON.parse(latestBytes.toString('utf8'));assert(latest?.policy?.id==='hl-flow-oi-h4-observe-001'&&Number.isSafeInteger(latest.updatedAt)&&latest.updatedAt>=0,'h4_invalid_latest');
  for(const x of copied)atomic(path.join(data,x.rel),x.bytes,data);atomic(path.join(data,'latest.json'),latestBytes,data);
  const manifest={schema:'hl-flow-oi-publication-001',repository:REPOSITORY,branch:BRANCH,runId,sourceCommit,checkpointAtUTC:new Date(now).toISOString(),latestUpdatedAt:latest.updatedAt,minuteFiles:copied.map(x=>({path:x.rel,bytes:x.bytes.length,rows:x.rows,sha256:digest(x.bytes)})),ordersEnabled:false};
  const manifestRel='runs/'+runId+'.json';atomic(path.join(data,manifestRel),Buffer.from(JSON.stringify(manifest,null,2)+'\n'),data);
  const stage=[MARKER,'latest.json',manifestRel,...copied.map(x=>x.rel)];gitFn(data,['add','--',...stage]);
  const dirty=gitFn(data,['diff','--cached','--name-only']).split('\n').filter(Boolean);assert(dirty.every(allowed),'h4_unexpected_staged_path');
  if(dirty.length){gitFn(data,['-c','user.name=hl-flow-oi-observer','-c','user.email=hl-flow-oi-observer@users.noreply.github.com','commit','-m','H4 observation checkpoint '+runId]);gitFn(data,['push','origin','HEAD:refs/heads/'+BRANCH]);}
  return {published:true,committed:dirty.length>0,branch:BRANCH,runId,files:copied.length,rows:copied.reduce((n,x)=>n+x.rows,0),latestUpdatedAt:latest.updatedAt,ordersEnabled:false};
}
function parse(argv){const mode=argv[0],a={};assert(['prepare','publish'].includes(mode),'h4_use_prepare_or_publish');for(let i=1;i<argv.length;i+=2){assert(['--data-dir','--runtime-dir','--run-id','--source-commit'].includes(argv[i])&&argv[i+1],'h4_invalid_publication_arguments');assert(!Object.hasOwn(a,argv[i]),'h4_duplicate_publication_argument');a[argv[i]]=argv[i+1];}assert(a['--data-dir']&&a['--runtime-dir'],'h4_data_and_runtime_required');return {mode,options:{dataDir:a['--data-dir'],runtimeDir:a['--runtime-dir'],runId:a['--run-id'],sourceCommit:a['--source-commit']}};}
if(require.main===module){try{const {mode,options}=parse(process.argv.slice(2));console.log(JSON.stringify(mode==='prepare'?prepare(options):publish(options)));}catch(e){console.error(e.message.startsWith('h4_')?e.message:'h4_publication_validation_failed');process.exitCode=1;}}
module.exports={REPOSITORY,REMOTE,BRANCH,MARKER,prepare,publish,parse,validateMinutes,checkData};
