// TC4 Pro+ 확인 조건 3개. 확정된 4시간봉만 쓴다. 홈 화면과 매시간 수집기가 같은 파일을 쓴다.
// 1 현재가가 직전 주 카마릴라 R4 위  2 마지막 4시간 종가가 60일 거래량 가치영역 상단(VAH) 위  3 DI+ > DI- 그리고 ADX(14) > 20
(function(root,f){const a=f();if(typeof module==='object'&&module.exports)module.exports=a;else root.TC4Plus=a})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict'
const F=4*3600000,D=6*F,W=7*D,LOOK=360,ROWS=100,FETCH=400,MIN=56
const BIG=['BTC','ETH','SOL','XRP','DOGE','BNB','ADA','LINK','AVAX','LTC']
const sum=a=>a.reduce((s,x)=>s+x,0)
// 거래량을 각 봉의 고가~저가에 고르게 나눠 담고, 가장 많은 칸에서 68%가 될 때까지 넓힌 위쪽 끝
function vah(b){
 const lo=Math.min(...b.map(r=>r[2])),hi=Math.max(...b.map(r=>r[1])),step=(hi-lo)/ROWS,bin=Array(ROWS).fill(0)
 if(!(step>0))return null
 for(const [,h,l,,v] of b){
  if(!(h>l))continue
  for(let k=Math.max(0,Math.floor((l-lo)/step)-1);k<ROWS&&lo+k*step<h;k++){const o=Math.min(h,lo+(k+1)*step)-Math.max(l,lo+k*step);if(o>0)bin[k]+=v*o/(h-l)}
 }
 let k=0;for(let i=1;i<ROWS;i++)if(bin[i]>bin[k])k=i
 let a=k,z=k,s=bin[k];const goal=.68*sum(bin)
 while(s<goal&&!(a===0&&z===ROWS-1)){
  const up=z<ROWS-1?bin[z+1]:0,dn=a>0?bin[a-1]:0
  if(up>=dn&&z<ROWS-1){s+=up;z++}else{s+=dn;a--}
 }
 return lo+(z+1)*step
}
function dmi(b,n=14){
 let tr=0,up=0,dn=0;const dx=[]
 b.forEach(([,h,l],i)=>{
  const q=b[i-1],u=q?h-q[1]:0,d=q?q[2]-l:0,t=q?Math.max(h-l,Math.abs(h-q[3]),Math.abs(l-q[3])):h-l,p=u>d&&u>0?u:0,m=d>u&&d>0?d:0
  if(i){tr+=(t-tr)/n;up+=(p-up)/n;dn+=(m-dn)/n}else{tr=t;up=p;dn=m}
  dx.push(up+dn>0?100*Math.abs(up-dn)/(up+dn):0)
 })
 return {adx:sum(dx.slice(-n))/n,plus:100*up/tr,minus:100*dn/tr}
}
// bars: [[시작시각, 고가, 저가, 종가, 거래량]...] 오래된 것부터. 빠진 봉이 있으면 계산하지 않는다.
function levels(bars,now){
 const b=bars.filter(r=>r[0]+F<=now),slot=Math.floor(now/F)*F,v=b.slice(-LOOK)
 if(v.length<LOOK||!v.every((r,i)=>r[0]===slot+(i-LOOK)*F&&r[1]>=r[3]&&r[3]>=r[2]&&r[2]>0&&r[4]>=0))return null
 const week=t=>Math.floor((t-4*D)/W),w=v.filter(r=>week(r[0])===week(slot)-1)
 if(w.length!==42)return null
 const h=Math.max(...w.map(r=>r[1])),l=Math.min(...w.map(r=>r[2])),top=vah(v),x=dmi(b)
 if(top===null||!Number.isFinite(x.adx))return null
 return {slot,close:v.at(-1)[3],r4:w.at(-1)[3]+(h-l)*.55,vah:top,...x}
}
const marks=(x,px)=>[px>x.r4,x.close>x.vah,x.plus>x.minus&&x.adx>20]
const request=(coin,now)=>({type:'candleSnapshot',req:{coin,interval:'4h',startTime:Math.floor(now/F)*F-FETCH*F,endTime:now-1}})
const rows=raw=>raw.map(r=>[r.t,+r.h,+r.l,+r.c,+r.v])
// setups: rules.prepare 결과(체결·미결제약정 점수를 더하기 전). 과거 시험과 같은 문턱 56/80.
function candidates(setups){return setups.filter(s=>s.sign===1&&BIG.includes(s.coin)).map(s=>({coin:s.coin,base:Math.round(sum([0,1,2,3,6].map(i=>s.parts[i]))*10)/10,vote:s.vote,rs:s.rs})).filter(s=>s.base>=MIN).sort((a,b)=>b.base-a.base)}
return {F,BIG,MIN,LOOK,vah,dmi,levels,marks,request,rows,candidates}
})
