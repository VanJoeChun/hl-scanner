'use strict'
// Completed 5-minute candles only. A pivot can affect decisions from its fifth right-hand close.
const F=300000
function pivots(rows,i,w=5){
 const j=i-w
 if(j<w)return {}
 const span=rows.slice(j-w,i+1),v=rows[j],out={}
 for(const [key,k,d] of [['hi',2,1],['lo',3,-1]]){
  if(span.every((p,n)=>n<=w?d*(p[k]-v[k])<=0:d*(p[k]-v[k])<0))out[key]=v[k]
 }
 return out
}
function events(rows){
 let hi=null,lo=null,hUsed=false,lUsed=false
 const list=[]
 for(let i=0;i<rows.length;i++){
  const p=pivots(rows,i)
  if(p.hi!=null){hi=p.hi;hUsed=false}
  if(p.lo!=null){lo=p.lo;lUsed=false}
  const [t,o,h,l,c]=rows[i]
  const bull=lo!=null&&!lUsed&&l<lo&&c>lo,bear=hi!=null&&!hUsed&&h>hi&&c<hi
  if(bull)lUsed=true
  if(bear)hUsed=true
  if(bull===bear||hi==null||lo==null)continue
  const sign=bull?1:-1
  if(sign*(c-o)<=0)continue
  const stop=bull?l:h,target=bull?hi:lo,level=bull?lo:hi
  if(sign*(target-c)<=0)continue
  list.push({sign,stop,target,level,time:t+3*F,wick:Math.abs(level-stop)/(h-l),recover:sign*(c-level)/(h-l)})
 }
 return list
}
function inspect(raw,now,px){
 const cutoff=Math.floor(now/F)*F
 const end=Math.min(cutoff,(raw.at(-1)?.[0]??0)+F)
 if(cutoff-end>F)return null
 const by=new Map(raw.filter(x=>x[0]<end).map(x=>[x[0],x]))
 const five=[]
 for(let t=end-F;t>=end-450*F;t-=F){
  const v=by.get(t)
  if(!v||!v.every(Number.isFinite)||v[3]<=0||v[2]<Math.max(v[4],v[1])||v[3]>Math.min(v[4],v[1]))break
  five.unshift(v)
 }
 if(five.length<120)return null
 const q=[]
 for(let i=0;i+2<five.length;i++){
  const [t,o]=five[i]
  if(t%(3*F))continue
  const part=five.slice(i,i+3)
  q.push([t,o,Math.max(...part.map(x=>x[2])),Math.min(...part.map(x=>x[3])),part[2][4]])
 }
 const e=events(q).at(-1)
 if(!e||now-e.time>=3600000)return []
 const s=e.sign
 if(s*(px-e.level)<=0||s*(e.target-px)<=0)return []
 let threshold=null
 for(let i=0;i<five.length&&five[i][0]+F<=e.time;i++){
  const p=pivots(five,i)
  threshold=(s===1?p.hi:p.lo)??threshold
 }
 const after=five.filter(x=>x[0]>=e.time)
 if(after.some(b=>s===1?(b[3]<=e.stop||b[2]>=e.target):(b[2]>=e.stop||b[3]<=e.target)))return []
 const entryClose=q.find(x=>x[0]+3*F===e.time)[4]
 if(threshold==null||s*(threshold-entryClose)<=0||s*(e.target-threshold)<=0)threshold=null
 const confirmed=threshold==null?null:after.find(b=>s*(b[4]-threshold)>0)
 const rr=(e.target-px)/(px-e.stop)
 const quality=Math.round(100*(.35*e.recover+.25*e.wick+.20*Math.min(1,rr/2)+.20*(1-(now-e.time)/3600000))*10)/10
 return [{...e,threshold,bosAt:confirmed?confirmed[0]+F:null,quality,rr}]
}
function select(ranked,cache,five,now,pro,unavailable){
 const signals=[],gaps=[]
 const day=Math.floor(now/86400000)*86400000
 for(const r of ranked){
  const a=cache[r.coin]
  if(a?.day===day&&(a.fresh||a.gap))continue
  if(a?.day!==day||!a.daily?.length){gaps.push(r.coin);continue}
  if(a.daily.length<200)continue
  const list=inspect(five.get(r.coin)||[],now,r.px)
  if(!list){gaps.push(r.coin);continue}
  for(const x of list){
   const match=pro.find(p=>p.coin===r.coin&&p.sign===x.sign)
   signals.push({...x,coin:r.coin,pro:match?.score??null,combined:match?Math.round((.6*match.score+.4*x.quality)*10)/10:null})
  }
 }
 const picks=[]
 for(const sign of [1,-1]){
  const same=signals.filter(p=>p.sign===sign)
  for(const [model,key] of [['Liquidity','quality'],['Pro+Liquidity','combined']]){
   if(key==='combined'&&unavailable)continue
   const pick=same.filter(p=>p[key]!=null).sort((a,b)=>b[key]-a[key])[0]
   if(pick)picks.push({...pick,model,returns:{}})
  }
 }
 return {picks,gaps,count:signals.length}
}
module.exports={inspect,events,pivots,select}
