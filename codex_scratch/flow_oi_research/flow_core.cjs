/* PREREG_SELECT_003 H4: exact server-time / receipt-time evidence; public data only. */
'use strict';
const crypto=require('node:crypto');
const MIN=60000,WINDOW=60*MIN,GAP=20000,EDGE=2*MIN;
const POLICY=Object.freeze({id:'hl-flow-oi-h4-observe-001',prereg:'PREREG_SELECT_003.md',windowMs:WINDOW,maxSilenceMs:GAP,edgeToleranceMs:EDGE,dedupeKey:'coin|time|tid',aggressor:'side B=buy A=sell (official notation)',oiUnit:'base coin units (empirical 2026-12-09)',evidenceSchema:'h4-minute-evidence-002'});
const stamp=x=>Number.isSafeInteger(x)&&x>=0;
function createCoin(coin){return {coin,nonce:crypto.randomUUID(),sessionSequence:0,sessions:[],seen:new Set(),seenOrder:[],buckets:new Map(),ctx:[],lastMsgAt:null,dupes:0,snapshotDropped:0,invalid:0}}
function openSession(c,at){if(!stamp(at))throw Error('invalid session time');const old=c.sessions.at(-1);if(old&&old.end===null)closeSession(c,at,'resubscribe');c.sessions.push({id:c.nonce+':'+(++c.sessionSequence),start:at,end:null,lastMsgAt:at,silences:[],messages:[]});c.lastMsgAt=at}
function closeSession(c,at,reason){const s=c.sessions.at(-1);if(s&&s.end===null){if(!stamp(at)||at<s.start)throw Error('invalid close time');s.end=at;s.reason=reason;if(at-s.lastMsgAt>GAP)s.silences.push([s.lastMsgAt,at])}}
function heartbeat(c,at){const s=c.sessions.at(-1);if(!s||s.end!==null||!stamp(at)||at<s.lastMsgAt)return false;if(at-s.lastMsgAt>GAP)s.silences.push([s.lastMsgAt,at]);s.lastMsgAt=at;c.lastMsgAt=at;if(s.messages.at(-1)!==at)s.messages.push(at);return true}
function addTrades(c,trades,receivedAt){const s=c.sessions.at(-1);if(!s||s.end!==null||!heartbeat(c,receivedAt))return {accepted:0};let acc=0;
  for(const t of trades){const time=+t.time,tid=t.tid,px=+t.px,sz=+t.sz;
    if(!stamp(time)||time>receivedAt+1000||t.coin&&t.coin!==c.coin||!['B','A'].includes(t.side)||!Number.isFinite(px)||!Number.isFinite(sz)||!(px>0&&sz>0)||tid===undefined||tid===null){c.invalid++;continue}
    if(time<s.start){c.snapshotDropped++;continue}const key=time+'|'+tid;if(c.seen.has(key)){c.dupes++;continue}c.seen.add(key);c.seenOrder.push([key,time]);
    const m=Math.floor(time/MIN)*MIN;let b=c.buckets.get(m);if(!b){b={buy:0,sell:0,n:0,firstRecv:receivedAt,lastRecv:receivedAt,groups:new Map(),dirty:true};c.buckets.set(m,b)}
    const notional=px*sz,k=s.id+'|'+time+'|'+receivedAt;let g=b.groups.get(k);if(!g){g={sessionId:s.id,event:[time,receivedAt,0,0,0]};b.groups.set(k,g)}
    if(t.side==='B'){b.buy+=notional;g.event[2]+=notional}else{b.sell+=notional;g.event[3]+=notional}b.n++;g.event[4]++;b.lastRecv=receivedAt;b.dirty=true;acc++}
  return {accepted:acc}}
function addCtx(c,ctx,receivedAt){const s=c.sessions.at(-1);if(!s||s.end!==null||!heartbeat(c,receivedAt))return;const oi=+ctx.openInterest,mark=+ctx.markPx;if(Number.isFinite(oi)&&Number.isFinite(mark)&&oi>0&&mark>0)c.ctx.push({at:receivedAt,oi,mark,sessionId:s.id});else c.invalid++}
function prune(c,now,keepMs=3*WINDOW){const lim=now-keepMs;for(const [k,b] of c.buckets)if(k<lim)c.buckets.delete(k);
  c.seenOrder=c.seenOrder.filter(([key,time])=>{if(time>=lim)return true;c.seen.delete(key);return false});
  while(c.ctx.length&&c.ctx[0].at<lim)c.ctx.shift();for(const s of c.sessions){const old=s.messages.filter(x=>x<lim).at(-1);s.messages=s.messages.filter(x=>x>=lim);if(old!==undefined)s.messages.unshift(old)}c.sessions=c.sessions.filter(s=>s.end===null||s.end>=lim)}
// Coverage is computed using only messages available before b. A future message
// or a future close must not retroactively supply a heartbeat at decision time.
function covered(c,a,b){const candidates=c.sessions.filter(s=>s.start<=a&&(s.end===null||s.end>=b));if(!candidates.length)return {ok:false,reason:'no_continuous_session'};
  let reason='silence_at_window_end';for(const s of candidates){const points=[s.start,...s.messages.filter(x=>x<b)],last=points.at(-1);if(b-last>GAP)continue;let gap=false;
    for(let i=1;i<points.length;i++)if(points[i]-points[i-1]>GAP&&points[i-1]<b&&points[i]>a){gap=true;break}if(gap){reason='silence_gap_in_window';continue}return {ok:true,sessionId:s.id}}
  return {ok:false,reason}}
function nearest(arr,t,tol){let best=null;for(const p of arr){if(p.at>=t)break;if(t-p.at<=tol)best=p}return best}
function h4(c,t,d){const a=t-WINDOW,cov=covered(c,a,t);if(!cov.ok)return {status:'unknown',reason:cov.reason};
  const samples=c.ctx.filter(x=>x.at<t&&x.sessionId===cov.sessionId),p1=nearest(samples,t,EDGE),start=samples.filter(x=>Math.abs(x.at-a)<=EDGE).sort((x,y)=>Math.abs(x.at-a)-Math.abs(y.at-a))[0];
  if(!start||!p1)return {status:'unknown',reason:'missing_ctx_sample_at_window_edge'};let buy=0,sell=0,n=0;
  for(const b of c.buckets.values())for(const g of b.groups.values()){const [time,receivedAt,bv,sv,count]=g.event;if(g.sessionId===cov.sessionId&&time>=a&&time<t&&receivedAt<t){buy+=bv;sell+=sv;n+=count}}
  if(!(buy+sell>0))return {status:'unknown',reason:'no_trades_in_window'};const r=d*Math.log(p1.mark/start.mark),o=Math.log(p1.oi/start.oi),f=d*(buy-sell)/(buy+sell);
  return {status:r>0&&o>0&&f>0?'enter':'skip',features:{r,o,f,buyNotional:buy,sellNotional:sell,trades:n,markStart:start.mark,markEnd:p1.mark,oiStart:start.oi,oiEnd:p1.oi,startAt:start.at,endAt:p1.at},window:[a,t],policy:POLICY.id};}
function minuteEvidence(c,m,at){const b=c.buckets.get(m),ctx=c.ctx.filter(x=>x.at>=m&&x.at<m+MIN),segments=[];
  for(const s of c.sessions){const events=b?[...b.groups.values()].filter(g=>g.sessionId===s.id).map(g=>g.event.slice()):[],samples=ctx.filter(x=>x.sessionId===s.id).map(x=>[x.at,x.oi,x.mark]),messages=s.messages.filter(x=>x>=m&&x<m+MIN);
    if(!(s.start<m+MIN&&(s.end===null||s.end>=m))&&!events.length&&!samples.length&&!messages.length)continue;
    segments.push({session:{id:s.id,start:s.start,end:s.end},flowEvents:events,ctxSamples:samples,heartbeats:messages})}
  const cov=covered(c,m,m+MIN),last=ctx.at(-1);return {schema:POLICY.evidenceSchema,coin:c.coin,m,writtenAt:at,intervalComplete:at>=m+MIN,segments,buy:b?.buy||0,sell:b?.sell||0,n:b?.n||0,oi:last?.oi??null,mark:last?.mark??null,ctxAt:last?.at??null,covered:cov.ok,why:cov.ok?undefined:cov.reason};}
module.exports={POLICY,createCoin,openSession,closeSession,heartbeat,addTrades,addCtx,prune,covered,h4,minuteEvidence};
