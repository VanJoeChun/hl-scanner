/* v5 방향 판단 연구 — 공개 시세만 사용. 주문·지갑·인증 없음.
   Node 22: node research.cjs --fetch data.json   (공개 API에서 자료 수집)
            node research.cjs --eval data.json    (사전 등록된 평가 실행)
   브라우저: 이 파일 내용을 실행하면 globalThis.V5R 사용 가능. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.V5R=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const H4=144e5,D1=864e5,H=36e5;
// ---- 사전 등록 (2026-12-08, 결과를 보기 전에 고정) ----
const PREREG=Object.freeze({
  version:'v5-research-prereg-001',
  decisionHoursUTC:[0,8,16],          // 8시간마다 판단 (4시간봉 마감 시각)
  trainEnd:Date.UTC(2026,0,1),        // 학습: 자료 시작 ~ 2025-12-31
  testStart:Date.UTC(2026,0,2),       // 1일 엠바고 후 미사용 검증: 2026-01-02 ~ 2026-10-16
  testEnd:Date.UTC(2026,9,17),
  viewedStart:Date.UTC(2026,9,18),    // 이미 본 50일(급락장) — 독립 검증 아님, 별도 보고
  cost:{takerFee:0.00045,slip:0.0002},
  stopAtr4h:1.0,                       // 모든 모형 공통 보호 손절 (4시간 ATR14 1배)
  horizons:[8,24],                     // 시간
  minDailyBars:60,min4hBars:150,
  selectRule:'학습 구간에서 모든 기준선(B1~B3)과 V4P보다 24h 비용 포함 일별평균 순R이 높고, 균형정확도(24h)도 V4P 이상인 후보 중 일별평균 순R 최고 1개를 사전 선택. 없으면 선택 없음(v4 유지).'
});
const ema=(vals,n)=>{const out=new Array(vals.length).fill(NaN);if(vals.length<n)return out;let v=vals.slice(0,n).reduce((a,b)=>a+b,0)/n;out[n-1]=v;const a=2/(n+1);for(let i=n;i<vals.length;i++){v+=a*(vals[i]-v);out[i]=v}return out};
const atrArr=(b,n=14)=>{const out=new Array(b.length).fill(NaN);if(b.length<n+1)return out;const tr=[NaN];for(let i=1;i<b.length;i++)tr.push(Math.max(b[i].h-b[i].l,Math.abs(b[i].h-b[i-1].c),Math.abs(b[i].l-b[i-1].c)));let v=0;for(let i=1;i<=n;i++)v+=tr[i];v/=n;out[n]=v;for(let i=n+1;i<b.length;i++){v=(v*(n-1)+tr[i])/n;out[i]=v}return out};
const norm=(rows,ms)=>{const m=new Map();for(const r of rows){const t=+r.t;if(t%ms!==0)continue;m.set(t,{t,o:+r.o,h:+r.h,l:+r.l,c:+r.c})}const a=[...m.values()].sort((x,y)=>x.t-y.t);for(let i=1;i<a.length;i++)if(a[i].t!==a[i-1].t+ms)a[i].gap=true;return a};
// 마지막 완료봉 index: 시작시각+폭 <= asOf
const lastDone=(a,ms,asOf)=>{let lo=0,hi=a.length-1,ans=-1;while(lo<=hi){const m=(lo+hi)>>1;if(a[m].t+ms<=asOf){ans=m;lo=m+1}else hi=m-1}return ans};
function prepare(data){
  const S={};
  for(const name of Object.keys(data.c4h)){
    const h=norm(data.c4h[name],H4),d=norm(data.c1d[name]||[],D1);
    if(!h.length||!d.length)continue;
    const hc=h.map(x=>x.c),dc=d.map(x=>x.c);
    S[name]={h,d,h20:ema(hc,20),h50:ema(hc,50),hatr:atrArr(h),d20:ema(dc,20),d50:ema(dc,50)};
    const s=S[name];s.atrPct=s.hatr.map((v,i)=>v/h[i].c);
  }
  return S;
}
// 판단 시점 t의 특징값 — t 이전에 완료된 봉만 사용
function features(S,name,t,btc){
  const s=S[name];const id=lastDone(s.d,D1,t),ih=lastDone(s.h,H4,t);
  if(id<PREREG.minDailyBars||ih<PREREG.min4hBars)return null;
  if(s.h[ih].t+H4!==t)return null; // 판단 시각에 막 마감된 4시간봉 필요
  const ib=lastDone(btc.d,D1,t);if(ib<PREREG.minDailyBars)return null;
  const f={name,t,dClose:s.d[id].c,d20:s.d20[id],d50:s.d50[id],hClose:s.h[ih].c,h20:s.h20[ih],h50:s.h50[ih],atr4h:s.hatr[ih],
    btcClose:btc.d[ib].c,btc50:btc.d50[ib],btc50prev5:btc.d50[ib-5]};
  f.ext=(f.hClose-f.h20)/f.atr4h;
  f.rs14=name==='BTC'?null:(s.d[id].c/s.d[id-14].c-1)-(btc.d[ib].c/btc.d[ib-14].c-1);
  // 변동성 국면: 최근 90일(540개 4시간봉) ATR% 대비 현재 백분위
  const w=s.atrPct.slice(Math.max(0,ih-539),ih+1).filter(Number.isFinite);f.volPct=w.filter(x=>x<=s.atrPct[ih]).length/w.length;
  f.ih=ih;
  return f;
}
const dailyDir=f=>f.dClose>f.d50&&f.d20>f.d50?1:f.dClose<f.d50&&f.d20<f.d50?-1:0;
const h4Dir=f=>f.hClose>f.h50&&f.h20>f.h50?1:f.hClose<f.h50&&f.h20<f.h50?-1:0;
const btcDir=f=>f.btcClose>f.btc50?1:f.btcClose<f.btc50?-1:0;
// ---- 모형: 1=상승 우세(롱), -1=하락 우세(숏), 0=판단 유보 ----
const MODELS={
  B1_BTC_EMA50:(f)=>btcDir(f),
  B2_OWN_DAILY:(f)=>dailyDir(f),
  B3_BREADTH:(f,ctx)=>ctx.breadth>0.5?1:ctx.breadth<0.5?-1:0,
  V4P_PROXY:(f)=>{const d=dailyDir(f);if(d===1)return f.rs14!==null&&f.rs14>0&&Math.abs(f.ext)<=1.5&&h4Dir(f)===1?1:0;
    if(d===-1)return h4Dir(f)===-1&&f.ext>=-1&&f.ext<=1.5?-1:0;return 0},
  C1_ALIGN_MARKET:(f)=>{const d=dailyDir(f);return d!==0&&h4Dir(f)===d&&btcDir(f)===d?d:0},
  C2_RS_BREADTH:(f,ctx)=>{const up=f.dClose>f.d50,rsOk=s=>f.rs14===null||s*f.rs14>0;
    if(ctx.breadth>=0.5&&up&&rsOk(1))return 1;if(ctx.breadth<0.5&&!up&&rsOk(-1))return -1;return 0},
  C3_ALIGN_LOWVOL:(f)=>{const d=MODELS.C1_ALIGN_MARKET(f);return d!==0&&f.volPct<=0.8?d:0}
};
// 결과: 다음 4시간봉 시가 진입, 공통 보호 손절, 시간 청산
function outcome(S,name,t,dir,hours,f){
  const s=S[name],i0=f.ih+1;const n=hours/4;if(i0+n-1>=s.h.length)return null;
  for(let k=i0;k<i0+n;k++)if(s.h[k].t!==t+(k-i0)*H4)return null; // 누락 봉이면 제외
  const {takerFee:fee,slip}=PREREG.cost;const entry=s.h[i0].o,eE=entry*(1+dir*slip);
  const fut=s.h[i0+n-1].c;const ret=fut/entry-1;
  if(!dir)return {ret};
  const stop=entry-dir*PREREG.stopAtr4h*f.atr4h;const unit=x=>{const xe=x*(1-dir*slip);return dir*(xe-eE)-fee*(eE+xe)};
  const risk=-unit(stop);let pnl=null,how='time';
  for(let k=i0;k<i0+n;k++){const b=s.h[k];
    if(dir===1?b.o<=stop:b.o>=stop){pnl=unit(b.o);how='gap';break}
    if(dir===1?b.l<=stop:b.h>=stop){pnl=unit(stop);how='stop';break}}
  if(pnl===null)pnl=unit(fut);
  return {ret,r:pnl/risk,how,win:pnl>0};
}
function run(data,opt={}){
  const S=prepare(data);const btc=S.BTC;if(!btc)throw Error('BTC 자료 없음');
  const names=Object.keys(S);const tStart=btc.h[0].t+200*H4,tEnd=btc.h.at(-1).t+H4;
  const rows=[];
  for(let t=Math.ceil(tStart/D1)*D1;t<=tEnd;t+=8*H){
    const fs=[];for(const n of names){const f=features(S,n,t,btc);if(f)fs.push(f)}
    if(fs.length<5)continue;
    const breadth=fs.filter(f=>f.dClose>f.d50).length/fs.length;const ctx={breadth};
    for(const f of fs){const row={t,name:f.name,breadth,features:{dDir:dailyDir(f),h4Dir:h4Dir(f),btcDir:btcDir(f),rs14:f.rs14,ext:f.ext,volPct:f.volPct},pred:{},out:{}};
      for(const m in MODELS)row.pred[m]=MODELS[m](f,ctx);
      for(const hz of PREREG.horizons){row.out[hz]={};const base=outcome(S,f.name,t,0,hz,f);if(!base){row.out[hz]=null;continue}row.out[hz].ret=base.ret;
        for(const m in MODELS){const d=row.pred[m];if(d)row.out[hz][m]=outcome(S,f.name,t,d,hz,f)}}
      rows.push(row)}
  }
  return rows;
}
const segOf=t=>t+24*H<=PREREG.trainEnd?'train':t>=PREREG.testStart&&t+24*H<=PREREG.testEnd?'test':t>=PREREG.viewedStart?'viewed':'embargo';
function summarize(rows,model,hz,filt=()=>true){
  const R=rows.filter(r=>r.out[hz]&&filt(r));const tot=R.length;const act=R.filter(r=>r.pred[model]&&r.out[hz][model]);
  const up=act.filter(r=>r.out[hz].ret>0),dn=act.filter(r=>r.out[hz].ret<0);
  const recUp=up.length?up.filter(r=>r.pred[model]===1).length/up.length:NaN,recDn=dn.length?dn.filter(r=>r.pred[model]===-1).length/dn.length:NaN;
  const acc=act.length?act.filter(r=>r.pred[model]*r.out[hz].ret>0).length/act.length:NaN;
  const rs=act.map(r=>r.out[hz][model].r);const gp=rs.filter(x=>x>0).reduce((a,b)=>a+b,0),gl=-rs.filter(x=>x<0).reduce((a,b)=>a+b,0);
  // 같은 판단 시각의 여러 코인은 하나로 묶어 일 단위 평균 → 날짜 간 t값
  const byDay=new Map();for(const r of act){const d=Math.floor(r.t/D1);if(!byDay.has(d))byDay.set(d,[]);byDay.get(d).push(r.out[hz][model].r)}
  const dm=[...byDay.values()].map(a=>a.reduce((x,y)=>x+y,0)/a.length);const mu=dm.reduce((a,b)=>a+b,0)/(dm.length||1);
  const sd=Math.sqrt(dm.reduce((a,b)=>a+(b-mu)**2,0)/Math.max(1,dm.length-1));
  let eq=0,pk=0,dd=0;for(const x of dm){eq+=x;pk=Math.max(pk,eq);dd=Math.max(dd,pk-eq)}
  const longs=act.filter(r=>r.pred[model]===1),shorts=act.filter(r=>r.pred[model]===-1);
  const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:NaN;
  return {model,hz,n:act.length,coverage:tot?act.length/tot:NaN,acc,balAcc:(recUp+recDn)/2,
    meanR:mean(rs),pf:gl?gp/gl:NaN,worstR:rs.length?Math.min(...rs):NaN,days:dm.length,dayMeanR:mu,dayT:dm.length>1?mu/(sd/Math.sqrt(dm.length)):NaN,ddDaySumR:dd,
    long:{n:longs.length,acc:mean(longs.map(r=>r.out[hz].ret>0?1:0)),meanR:mean(longs.map(r=>r.out[hz][model].r))},
    short:{n:shorts.length,acc:mean(shorts.map(r=>r.out[hz].ret<0?1:0)),meanR:mean(shorts.map(r=>r.out[hz][model].r))}};
}
function select(train){ // 사전 등록 규칙 그대로 적용
  const g=m=>train[m];const bases=['B1_BTC_EMA50','B2_OWN_DAILY','B3_BREADTH','V4P_PROXY'];
  const ok=['C1_ALIGN_MARKET','C2_RS_BREADTH','C3_ALIGN_LOWVOL'].filter(c=>bases.every(b=>g(c).dayMeanR>g(b).dayMeanR)&&g(c).balAcc>=g('V4P_PROXY').balAcc);
  ok.sort((a,b)=>g(b).dayMeanR-g(a).dayMeanR);return ok[0]||null;
}
function report(rows){
  const out={prereg:PREREG,segments:{},regime:{}};
  for(const seg of ['train','test','viewed']){out.segments[seg]={};for(const hz of PREREG.horizons){out.segments[seg][hz]={};for(const m in MODELS)out.segments[seg][hz][m]=summarize(rows,m,hz,r=>segOf(r.t)===seg)}}
  out.selected=select(out.segments.train[24]);
  // 국면별(BTC 일봉 EMA50 위/아래), 학습+검증만
  for(const reg of [1,-1]){out.regime[reg]={};for(const m in MODELS)out.regime[reg][m]=summarize(rows,m,24,r=>segOf(r.t)==='test'&&r.features.btcDir===reg)}
  const span=s=>{const a=rows.filter(r=>segOf(r.t)===s).map(r=>r.t);return a.length?[new Date(Math.min(...a)).toISOString().slice(0,10),new Date(Math.max(...a)).toISOString().slice(0,10)]:null};
  out.spans={train:span('train'),test:span('test'),viewed:span('viewed')};
  out.coins={total:new Set(rows.map(r=>r.name)).size};
  return out;
}
async function fetchAll(post,log=()=>{},minVol=1e6){
  const [meta,ctx]=await post({type:'metaAndAssetCtxs'});const now=Date.now();
  const U=meta.universe.map((u,i)=>({name:u.name,vol:+ctx[i].dayNtlVlm,del:u.isDelisted})).filter(u=>!u.del&&(u.vol>=minVol||u.name==='BTC'));
  const data={fetchedAt:now,universe:U.map(u=>u.name),c4h:{},c1d:{}};
  for(const u of U){data.c4h[u.name]=await post({type:'candleSnapshot',req:{coin:u.name,interval:'4h',startTime:now-5000*H4,endTime:now}});
    data.c1d[u.name]=await post({type:'candleSnapshot',req:{coin:u.name,interval:'1d',startTime:now-3000*D1,endTime:now}});log(u.name)}
  return data;
}
return {PREREG,MODELS,prepare,features,outcome,run,summarize,select,report,fetchAll,segOf,dailyDir,h4Dir,btcDir,lastDone};
});
if(typeof require!=='undefined'&&require.main===module){(async()=>{const V=module.exports,fs=require('fs');const [cmd,file]=process.argv.slice(2);
  if(cmd==='--fetch'){const post=async b=>{for(let a=0;a<6;a++){const r=await fetch('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});if(r.ok)return r.json();await new Promise(z=>setTimeout(z,3000*(a+1)))}throw Error('API 실패')};
    const d=await V.fetchAll(async b=>{const x=await post(b);await new Promise(z=>setTimeout(z,600));return x},n=>process.stderr.write(n+' '));fs.writeFileSync(file,JSON.stringify(d));}
  else if(cmd==='--eval'){const d=JSON.parse(fs.readFileSync(file,'utf8'));console.log(JSON.stringify(V.report(V.run(d)),null,1));}
  else console.log('사용법: node research.cjs --fetch data.json | --eval data.json');})();}
