/* v5 방향 판단 관찰 모드 — 표시·기록 전용. 추천 순위·진입 조건·주문에 관여하지 않는다.
   규칙 C1(사전 등록 v5-research-prereg-001): 종목 일봉 추세, 4시간 추세, BTC 일봉 종가 vs EMA50 이 모두 같은 방향일 때만 판단, 아니면 유보.
   미사용 구간(2026-01-02~10-16) 검증에서 v4 근사 대비 개선이 확인되지 않았다(일평균 순R +0.001 vs −0.002, t≈0). 관찰용이다. */
(function(root,factory){const api=factory(root.HLCore||(typeof require==='function'?require('./core.js'):null));if(typeof module==='object'&&module.exports)module.exports=api;else root.HLDirection=api;})(typeof globalThis!=='undefined'?globalThis:this,function(C){
  'use strict';
  const MODEL=Object.freeze({id:'hl-v5-direction-C1-obs-001',rule:'일봉·4시간·BTC 방향 일치 시에만 판단',research:'codex_scratch/v5_research (prereg 001)',
    evidence:'2026-01-02~10-16 미사용 구간: 방향 정확도 49.5%, 균형정확도 0.488, 비용 포함 일평균 +0.001R (v4 근사 −0.002R). 개선 확인 안 됨.'});
  const trend=(closes)=>{const e20=C.emaLast(closes,20),e50=C.emaLast(closes,50),c=closes.at(-1);return {close:c,ema20:e20,ema50:e50,dir:c>e50&&e20>e50?1:c<e50&&e20<e50?-1:0}};
  const word=d=>d>0?'상승':d<0?'하락':'중립';
  // d1, h4, btcD1: 완료봉 배열(core.closedCandles 결과). breadth: {up,total} 또는 null.
  function judge({coin,d1,h4,btcD1,breadth,v4Side,asOf}){
    const out={model:MODEL.id,coin,asOf,verdict:0,label:'판단 유보',pros:[],cons:[],abstain:[],features:{},inputs:{}};
    try{
      for(const [k,rows,min] of [['d1',d1,60],['h4',h4,60],['btcD1',btcD1,60]]){
        if(!Array.isArray(rows)||rows.length<min)throw Error(k+' 완료봉 부족');
        if(Number.isFinite(asOf)&&rows.at(-1).T>=asOf)throw Error(k+' 미완성 봉 포함');
        out.inputs[k+'ClosedAt']=rows.at(-1).T;}
      const d=trend(d1.map(k=>k.c)),h=trend(h4.map(k=>k.c)),bc=btcD1.map(k=>k.c),b50=C.emaLast(bc,50),b=bc.at(-1)>b50?1:bc.at(-1)<b50?-1:0;
      const atr=C.atr(h4),pct=h4.slice(-541).map((k,i,a)=>i?Math.max(k.h-k.l,Math.abs(k.h-a[i-1].c),Math.abs(k.l-a[i-1].c))/k.c:NaN).filter(Number.isFinite);
      out.features={dailyDir:d.dir,h4Dir:h.dir,btcDir:b,daily:d,h4:h,btc:{close:bc.at(-1),ema50:b50},h4AtrPct:atr/h.close,
        breadth:breadth&&breadth.total?breadth.up/breadth.total:null};
      const items=[['일봉',d.dir],['4시간',h.dir],['BTC 일봉 EMA50',b]];
      const votes=items.map(x=>x[1]),allSame=votes.every(v=>v!==0&&v===votes[0]);
      if(allSame){out.verdict=votes[0];out.label=votes[0]>0?'상승 우세':'하락 우세';}
      for(const [name,v] of items){const text=`${name} ${word(v)}`;if(allSame)out.pros.push(text);else if(v===0)out.abstain.push(text);else (votes.filter(x=>x===v).length>=2?out.pros:out.cons).push(text);}
      if(!allSame)out.abstain.unshift('세 방향이 일치하지 않음');
      if(out.features.breadth!==null){const up=out.features.breadth;const t=`시장 폭(일봉 EMA50 위 종목) ${(up*100).toFixed(0)}%`;(out.verdict?(out.verdict>0?up>=.5:up<.5):false)?out.pros.push(t):out.cons.push(t);}
      if(v4Side){const s=v4Side==='L'?1:-1;out.agreeWithPick=out.verdict===0?null:out.verdict===s;}
    }catch(e){out.abstain.push('자료 확인 불가: '+e.message);out.error=e.message;}
    return out;
  }
  return {MODEL,judge};
});
