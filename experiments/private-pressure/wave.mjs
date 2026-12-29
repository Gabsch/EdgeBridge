import {stats,verify} from './check.mjs';

// The same caller drives the local binding graph and the scheduled Worker.
// Return only fixed synthetic observations. No request URLs or provider IDs.
export async function run(env) {
  const start=Date.now(), wave=crypto.randomUUID(), isolates=new Set();
  const out={wave,warm:[],ms:[],intact:0,statuses:[]};
  const text = bytes=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes);
  const holds=[];
  let phase='first', released=false, split=false, proven;
  function failed(reason) {
    proven ??= new Error(reason);
    throw proven;
  }
  async function send(path) {
    const res=await env.APP.fetch('https://app.invalid/'+path,{headers:{'x-pressure-run':wave}});
    const marker=res.headers.get('x-isolate');
    if (!/^[a-f0-9-]{36}$/.test(marker)) failed('missing-marker');
    isolates.add(marker);
    out.isolate ??= marker;
    if (marker!==out.isolate || res.status===421) {
      split=true;
      await res.body?.cancel();
      throw Error('split');
    }
    const bytes=new Uint8Array(await res.arrayBuffer());
    if (res.headers.has('x-partial')) failed('header-leak');
    return {bytes,status:res.status,observed:res.headers.get('x-observed')};
  }
  async function work(slot,expected,value) {
    const t=Date.now(),{bytes,status}=await send('work/'+slot);
    if(slot>=24) out.statuses[slot-24]=status;
    const valid=value==='' ? bytes.length===0
      : slot===29 ? bytes.length===262144 && !bytes.some(n=>n!==91)
      : slot>=9 && slot<=23 ? bytes.length===2 && bytes[0]===1 && bytes[1]===slot
      : text(bytes)===value;
    if (status!==expected || !valid) failed('response-'+slot+'-'+status);
    if (slot>=9 && slot<=23) out.intact++;
    return out.ms[slot]=Date.now()-t;
  }
  try {
    out.first=await work(0,200,'bound-0');
    phase='repeat';
    for(let i=1;i<=8;i++) out.warm.push(await work(i,200,'bound-'+i));
    phase='hold';
    for(let i=9;i<=23;i++) holds.push(work(i,200).then(()=>true,()=>false));
    const ready=await send('ready');
    out.ready=text(ready.bytes);
    if(ready.status!==200 || out.ready!=='15 15728640 0') throw Error('barrier-'+ready.status);
    phase='pressure';
    const outcomes=await Promise.allSettled([
      work(24,503,''),work(25,200,'bound-25'),work(26,499,''),work(27,499,''),work(28,502,'dependency')
    ]);
    const failure=outcomes.find(v=>v.status==='rejected');
    if(failure) throw failure.reason;
    out.siblingMs=outcomes[1].value;
    phase='release';
    const r=await send('release');
    released=true;
    if(r.status!==200 || text(r.bytes)!=='ok' || !(await Promise.all(holds)).every(Boolean)) throw Error('release');
    phase='recovery';
    await work(29,200);
    await work(30,200,'bound-30');
    await work(31,200,'bound-31');
    phase='stats';
    const s=await send('stats');
    if (s.status!==200) throw Error('observer');
    out.budget=stats(text(s.bytes));
    out.dispatch=JSON.parse(s.observed);
    out.waveMs=Date.now()-start;
    out.isolates=isolates.size;
    phase='verify';
    return {outcome:'PASS',...verify(out)};
  } catch (error) {
    // Cleanup remains bounded by each holder's own deadline even on split placement.
    if (holds.length && !released) await send('release').catch(()=>{});
    await Promise.all(holds);
    error=proven ?? error;
    const reason=/^(?:response-\d+-\d+|barrier-\d+|[a-z-]{1,28})$/.test(error?.message)
      ? error.message : 'transport';
    return {...out,isolates:isolates.size,phase,reason,outcome:split && !proven?'INCONCLUSIVE':'FAIL'};
  }
}
