'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const workflow=fs.readFileSync(path.join(__dirname,'hl-select-observe.yml'),'utf8');
test('selection workflow restores old v4 evidence read-only and pushes only its new data branch',()=>{
  assert.match(workflow,/fetch --depth=1 origin hl-v4-candle-data-001/);
  const pushes=[...workflow.matchAll(/^\s*git[^\n]*\bpush\b[^\n]*$/gm)].map(x=>x[0]);
  assert.equal(pushes.length,1);assert.match(pushes[0],/HEAD:refs\/heads\/hl-select-data-001\s*$/);
  assert.doesNotMatch(workflow,/cancel-in-progress:\s*true/);
  assert.match(workflow,/--scanner-dir source\/v4 --v4-data-dir v4-data --data-dir data/);
  assert.match(workflow,/SELECT_V4_SOURCE_COMMIT="\$\(git -C v4-data rev-parse HEAD\)" node /);
  assert.match(workflow,/git -C data add -- state\.json latest\.json runs/);
  assert.doesNotMatch(workflow,/TELEGRAM|secrets\.|\/exchange|wallet|privateKey/);
});
test('selection workflow keeps durable history and archives only this execution',()=>{
  assert.match(workflow,/cron: '3,18,33,48 \* \* \* \*'/);
  assert.match(workflow,/concurrency:\s*\n\s*group: hl-select-data-001/);
  assert.match(workflow,/if: always\(\) && steps\.collect\.outcome != 'skipped'/);
  assert.match(workflow,/data\/backup\.json\.gz/);
  assert.match(workflow,/data\/runs\/\*\*\/\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}\.json\.gz/);
  assert.doesNotMatch(workflow,/^\s+data\/runs\s*$/m);
  assert.match(workflow,/retention-days: 14/);
});
test('all workflow shell blocks parse as Bash without executing them',()=>{
  const lines=workflow.split('\n'),blocks=[];
  for(let i=0;i<lines.length;i++){
    const m=lines[i].match(/^(\s*)run: \|$/);if(!m)continue;
    const indent=m[1].length;const block=[];
    while(i+1<lines.length&&(lines[i+1].trim()===''||lines[i+1].match(/^\s*/)[0].length>indent))block.push(lines[++i].slice(indent+2));
    blocks.push(block.join('\n'));
  }
  assert.ok(blocks.length>=4);
  for(const shell of blocks){const r=spawnSync('bash',['-n'],{input:shell,encoding:'utf8'});assert.equal(r.status,0,r.stderr);}
});
