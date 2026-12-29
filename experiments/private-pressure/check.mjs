const MiB=1048576;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fields = 'active live abandoned peak rejected limit reserve body scratch snapshot transfer bodyPeak scratchPeak snapshotPeak transferPeak started completed disposed duplicates during canceled partial delays expired denied'.split(' ');
export function stats(text) {
  const values=text.split(' '), assembly=values.pop();
  if (values.length!==fields.length || !values.every(v=>/^\d+$/.test(v))) throw Error('stats');
  return {...Object.fromEntries(fields.map((f,i)=>[f,Number(values[i])])),assembly};
}
export function verify(x) {
  const {budget:b,dispatch:d}=x;
  const require=(ok,label)=>{ if(!ok) throw Error(label); };
  require(x.isolates===1 && uuid.test(x.isolate) && uuid.test(x.wave),'affinity');
  require(x.ready==='15 15728640 0' && x.intact===15,'holders');
  require(JSON.stringify(x.statuses)==='[503,200,499,499,502,200,200,200]','outcomes');
  require(x.warm.length===8 && [x.first,...x.warm,x.waveMs].every(t=>Number.isFinite(t) && t>=0),'clock');
  require(x.ms.length===32 && Array.from(x.ms).every(t=>Number.isSafeInteger(t) && t>=0 && t<=x.waveMs) &&
    x.first===x.ms[0] && x.warm.every((t,i)=>t===x.ms[i+1]) && x.siblingMs===x.ms[25],'timings');
  require(fields.every(f=>Number.isSafeInteger(b[f]) && b[f]>=0) &&
    [b.bodyPeak,b.scratchPeak,b.snapshotPeak,b.transferPeak].every(v=>v<=b.peak),'counters');
  const sum=values=>values.reduce((a,t)=>a+t,0);
  require(Number.isSafeInteger(x.waveMs) &&
    sum(x.ms.slice(0,9))+Math.max(...x.ms.slice(9,29))+sum(x.ms.slice(29))<=x.waveMs,'sequence');
  require(b.limit===16*MiB && b.reserve===MiB && b.peak>=15*MiB && b.peak<=b.limit,'limit');
  require(b.rejected===1 && b.denied===1 && b.during===0x1f000000,'admission');
  require(b.bodyPeak>=15*262144 && b.scratchPeak>=15*786432 && b.snapshotPeak>=262144 &&
    b.transferPeak>=16*Math.ceil(262144/3)+262144,'peaks');
  require([b.active,b.live,b.abandoned,b.body,b.scratch,b.snapshot,b.transfer,b.duplicates,b.expired]
    .every(v=>v===0),'reservations');
  require([b.started,b.completed,b.disposed].every(v=>v===0xffffffff),'lifetimes');
  require(b.partial===1 && b.canceled===3 && b.delays===1,'managed-cancellation');
  require(uuid.test(b.assembly),'assembly');
  require(d.starts===35 && d.finishes===35 && Number.isInteger(d.peak) && d.peak>=16 && d.peak<=64 &&
    d.retires===0 && d.timeouts===0 && JSON.stringify(d.pending)==='[0,0,0,0,0]','owners');
  require(d.sends===15 && d.before===1 && d.during===1 && d.cancels===2,'binding');
  require(d.selected==='base64-v1','transport');
  return x;
}
