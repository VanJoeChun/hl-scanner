/* Browser UI for user-reported stops. Never reads a trading account or sends an order. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./risk.js'));
  else {const api=factory(root.HLRisk);root.HLV6RiskController=api.createController(root);}
})(typeof globalThis!=='undefined'?globalThis:this,function(Risk){
  'use strict';
  function createController(env){
    const doc=env.document,now=env.now||Date.now,$=id=>doc?.getElementById?.(id),demo=Boolean(new URLSearchParams(env.location?.search||'').get('demo'));
    let store,lastSignature=null,timer;
    const empty=()=>({available:true,demo:true,blockedSides:[],until:{L:null,S:null},events:[],reasons:['합성 예제 · 수동 손절을 저장하지 않습니다']});
    if(!demo)try{store=Risk.createStore({storage:env.localStorage,now});}catch(e){store={getState:()=>({available:false,blockedSides:['L','S'],until:{L:null,S:null},events:[],reasons:['손절 기록 저장소 확인 실패 · 롱·숏 추천 보류: '+e.message]})};}
    const getState=()=>demo?empty():store.getState();
    function dispatch(state,source){if(typeof env.dispatchEvent==='function'&&typeof env.CustomEvent==='function')env.dispatchEvent(new env.CustomEvent('hl:v6-risk-change',{detail:{state,source}}));}
    function render(source='timer'){
      const state=getState(),node=$('riskStatus');
      if(node){
        if(demo)node.textContent='합성 예제 · 수동 손절을 기록하지 않습니다. 실제 계좌와 연결되지 않습니다.';
        else if(!state.available)node.textContent=state.reasons.join(' · ')+' · 새로고침하여 저장소를 다시 확인하세요. 실제 계좌와 연결되지 않습니다.';
        else if(state.blockedSides.length)node.textContent=state.blockedSides.map(side=>{const until=state.until[side],seconds=Math.max(0,Math.ceil((until-now())/1000)),time=new Date(until).toLocaleTimeString('ko-KR',{hour12:false,timeZoneName:'short'});return (side==='L'?'롱':'숏')+' 추천 보류 · '+time+'까지 · '+Math.floor(seconds/60)+'분 '+String(seconds%60).padStart(2,'0')+'초 남음';}).join(' / ')+' · 모든 종목에 적용 · 종료 후 재탐색 필요. 실제 계좌와 연결되지 않습니다.';
        else node.textContent='수동 손절 기록 기준: 같은 방향 추천 대기 없음. 실제 계좌를 자동 확인하지 않습니다. 손절했다면 해당 방향을 직접 기록하세요.';
      }
      for(const id of ['stopLong','stopShort']){const button=$(id);if(button)button.disabled=demo||!state.available;}
      const signature=JSON.stringify({available:state.available,blockedSides:state.blockedSides,until:state.until,events:state.events.map(e=>e.id),reasons:state.reasons});
      if(signature!==lastSignature){const initial=lastSignature===null;lastSignature=signature;if(!initial)dispatch(state,source);}
      return state;
    }
    function recordStop(side){if(demo)return render('demo');const result=store.recordStop?store.recordStop({side,at:now()}):getState();render('manual_stop');return result;}
    $('stopLong')?.addEventListener('click',()=>recordStop('L'));$('stopShort')?.addEventListener('click',()=>recordStop('S'));
    env.addEventListener?.('storage',e=>{if(e.key===null||e.key===Risk.DEFAULT_KEY||typeof e.key==='string'&&e.key.startsWith(Risk.DEFAULT_KEY+'.event.'))render('storage');});
    doc?.addEventListener?.('visibilitychange',()=>{if(!doc.hidden)render('visible');});
    render('initial');if(typeof env.setInterval==='function')timer=env.setInterval(()=>render('timer'),1000);
    return {getState,recordStop,render,demo,destroy(){if(timer!==undefined&&typeof env.clearInterval==='function')env.clearInterval(timer);}};
  }
  return {createController};
});
