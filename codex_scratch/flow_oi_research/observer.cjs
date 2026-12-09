/* H4 public-only observer; exact receipt-aware evidence, isolated from existing collectors. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto'),F=require('./flow_core.cjs');
const MIN=60000,WS_URL='wss://api.hyperliquid.xyz/ws',INFO='https://api.hyperliquid.xyz/info';
function args(v){const a={minutes:300,'min-volume':1e6};for(let i=0;i<v.length;i+=2){if(!['--data-dir','--minutes','--min-volume'].includes(v[i])||!v[i+1])throw Error('invalid observer argument');a[v[i].slice(2)]=v[i+1]}if(!a['data-dir'])throw Error('--data-dir required');a.minutes=+a.minutes;a['min-volume']=+a['min-volume'];if(!Number.isFinite(a.minutes)||a.minutes<=0||a.minutes>330||a['min-volume']!==1e6)throw Error('invalid fixed observation policy');return a}
function atomic(file,obj){fs.mkdirSync(path.dirname(file),{recursive:true});const t=file+'.tmp-'+crypto.randomUUID();fs.writeFileSync(t,JSON.stringify(obj));fs.renameSync(t,file)}
async function universe(fetchFn,minVol){const r=await fetchFn(INFO,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'metaAndAssetCtxs'}),signal:AbortSignal.timeout(15000)});if(r.ok===false)throw Error('public universe HTTP failure');const value=await r.json();if(!Array.isArray(value)||!Array.isArray(value[0]?.universe)||!Array.isArray(value[1])||value[0].universe.length!==value[1].length)throw Error('public universe schema');const [m,c]=value;
  return m.universe.map((u,i)=>{if(!u||typeof u.name!=='string'||!u.name||!Number.isFinite(+c[i]?.dayNtlVlm))throw Error('invalid public market');return {name:u.name,vol:+c[i].dayNtlVlm,del:u.isDelisted}}).filter(u=>!u.del&&u.vol>=minVol).map(u=>u.name).sort()}
function createObserver({dataDir,WS=globalThis.WebSocket,fetchFn=globalThis.fetch,now=Date.now,minVol=1e6}){
  const coins=new Map(),stats={reconnects:0,messages:0,errors:[],startedAt:now()};let ws=null,subscribed=new Set(),closing=false,lastFlushMin=null,reconnectTimer=null,pingTimer=null,wanted=[];
  const C=n=>{if(!coins.has(n))coins.set(n,F.createCoin(n));return coins.get(n)};
  const error=message=>{stats.errors.push({at:now(),error:message});if(stats.errors.length>50)stats.errors.shift()};
  function onMessage(raw){const at=now();stats.messages++;let msg;try{msg=JSON.parse(raw)}catch{error('invalid public websocket JSON');return}
    if(msg.channel==='trades'&&Array.isArray(msg.data)&&msg.data.length&&typeof msg.data[0].coin==='string'){F.addTrades(C(msg.data[0].coin),msg.data,at)}
    else if(msg.channel==='activeAssetCtx'&&msg.data&&typeof msg.data.coin==='string'&&msg.data.ctx){F.addCtx(C(msg.data.coin),msg.data.ctx,at)}}
  function subscribe(list){if(closing||!ws||ws.readyState!==1)return;for(const n of list){if(subscribed.has(n))continue;F.openSession(C(n),now());ws.send(JSON.stringify({method:'subscribe',subscription:{type:'trades',coin:n}}));ws.send(JSON.stringify({method:'subscribe',subscription:{type:'activeAssetCtx',coin:n}}));subscribed.add(n)}}
  function connect(){if(closing)return;const socket=new WS(WS_URL);ws=socket;subscribed=new Set();
    socket.onopen=()=>{if(socket===ws&&!closing)subscribe(wanted)};socket.onmessage=e=>{if(socket===ws&&!closing)onMessage(typeof e.data==='string'?e.data:String(e.data))};
    socket.onerror=e=>{if(!closing)error(String(e?.message||'ws_error'))};socket.onclose=()=>{if(socket!==ws)return;for(const c of coins.values())F.closeSession(c,now(),'ws_close');if(!closing){stats.reconnects++;reconnectTimer=setTimeout(()=>{reconnectTimer=null;if(!closing)connect()},Math.min(30000,2000*stats.reconnects))}}}
  async function refreshUniverse(){try{const list=await universe(fetchFn,minVol);if(!list.length)throw Error('empty eligible public universe');wanted=list;if(ws&&ws.readyState===1)subscribe(wanted);return true}catch(e){error('universe:'+e.message);return false}}
  function flush({includePartial=false}={}){const at=now(),m=Math.floor(at/MIN)*MIN-MIN,targets=new Set();if(lastFlushMin!==m){targets.add(m);lastFlushMin=m}if(includePartial)targets.add(m+MIN);
    for(const c of coins.values())for(const [old,b] of c.buckets)if(b.dirty&&old<m+MIN)targets.add(old);
    const grouped=new Map(),written=[];for(const target of [...targets].sort((a,b)=>a-b))for(const c of coins.values()){
      const row=F.minuteEvidence(c,target,at),d=new Date(target).toISOString(),file=path.join(dataDir,'minutes',d.slice(0,10),d.slice(11,13)+'.jsonl.gz');if(!grouped.has(file))grouped.set(file,[]);grouped.get(file).push(row);written.push([c,target]);}
    for(const [file,rows] of grouped){fs.mkdirSync(path.dirname(file),{recursive:true});fs.appendFileSync(file,zlib.gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n'))}for(const [c,target] of written){const b=c.buckets.get(target);if(b)b.dirty=false}
    for(const c of coins.values())F.prune(c,at);const current=[...coins.values()].map(c=>F.minuteEvidence(c,m,at));
    atomic(path.join(dataDir,'latest.json'),{policy:F.POLICY,updatedAt:at,coins:coins.size,subscribed:subscribed.size,messages:stats.messages,reconnects:stats.reconnects,errors:stats.errors.slice(-5),rssBytes:process.memoryUsage?.().rss??null,dupes:[...coins.values()].reduce((a,c)=>a+c.dupes,0),snapshotDropped:[...coins.values()].reduce((a,c)=>a+c.snapshotDropped,0),invalid:[...coins.values()].reduce((a,c)=>a+c.invalid,0),uncoveredLastMinute:current.filter(r=>!r.covered).map(r=>r.coin),closing});}
  function stop(){if(closing)return;closing=true;if(reconnectTimer)clearTimeout(reconnectTimer);if(pingTimer)clearInterval(pingTimer);for(const c of coins.values())F.closeSession(c,now(),'observer_stop');try{ws?.close()}catch{}flush({includePartial:true})}
  return {start:async()=>{if(!await refreshUniverse())throw Error('initial public universe unavailable');connect();pingTimer=setInterval(()=>{if(!closing&&ws?.readyState===1)try{ws.send(JSON.stringify({method:'ping'}))}catch{error('public websocket ping failed')}},30000)},refreshUniverse,flush,stop,_coins:coins,_onMessage:onMessage,_subscribe:l=>{wanted=l;subscribe(l)},stats};
}
module.exports={createObserver,universe};
if(require.main===module){(async()=>{const a=args(process.argv.slice(2));if(typeof WebSocket!=='function')throw Error('Node22 global WebSocket required');const o=createObserver({dataDir:a['data-dir'],minVol:a['min-volume']});await o.start();
  const t1=setInterval(()=>{try{o.flush()}catch(e){console.error('observer_flush_failed');finish(1)}},5000),t2=setInterval(()=>o.refreshUniverse(),60*MIN);let stopped=false;
  const finish=code=>{if(stopped)return;stopped=true;clearInterval(t1);clearInterval(t2);clearTimeout(deadline);try{o.stop()}catch{code=1;console.error('observer_final_flush_failed')}process.removeListener('SIGTERM',signal);process.removeListener('SIGINT',signal);setTimeout(()=>process.exit(code),500)};
  const signal=()=>finish(0),deadline=setTimeout(()=>finish(0),a.minutes*MIN);process.once('SIGTERM',signal);process.once('SIGINT',signal);
})().catch(e=>{console.error(e.message);process.exit(1)});}
