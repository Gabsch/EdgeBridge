import {DurableObject} from 'cloudflare:workers';
const root='https://local.invalid';
const empty=status=>new Response(null,{status});
const data=value=>Response.json(value,{headers:{'cache-control':'private, no-store'}});
const key='job7/1/reserve-one';
function ensure(condition,reason){if(!condition)throw Error(reason);}
const getJob=env=>env.JOBS.getByName('job7');
const getTool=env=>env.TOOLS.getByName('one-resource');
const probeNames=['erase','cancel'];
function activation(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS boots(n INTEGER PRIMARY KEY)');
  return sql.exec('INSERT INTO boots DEFAULT VALUES RETURNING n').one().n;
}

export class Tool extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.sql=ctx.storage.sql;
    this.boot=activation(this.sql);
    this.sql.exec('CREATE TABLE IF NOT EXISTS total(id INTEGER PRIMARY KEY,issued INTEGER,requests INTEGER)');
    this.sql.exec('INSERT OR IGNORE INTO total VALUES(1,0,0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS receipts(operation TEXT PRIMARY KEY,receipt INTEGER)');
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/replace')return this.ctx.abort('replace synthetic tool');
    if(path==='/status'||path==='/inspect'){
      if(path==='/inspect')await this.ctx.storage.deleteAlarm();
      return data({tool:this.boot,...this.sql.exec(
        'SELECT issued,requests,(SELECT count(*) FROM receipts) receipts FROM total WHERE id=1').one()});
    }
    if(path!=='/issue')return empty(404);
    const {operation}=await req.json();
    ensure(operation===key,'unknown instruction');
    return this.ctx.storage.transactionSync(()=>{
      const limited=this.sql.exec('UPDATE total SET requests=requests+1 WHERE id=1 AND requests<2 RETURNING requests').toArray();
      if(limited.length===0)return empty(409);
      const [old]=this.sql.exec('SELECT receipt FROM receipts WHERE operation=?',operation);
      if(old)return data({operation,receipt:old.receipt,replay:true,tool:this.boot});
      const {issued}=this.sql.exec('UPDATE total SET issued=issued+1 WHERE id=1 RETURNING issued').one();
      this.sql.exec('INSERT INTO receipts VALUES(?,?)',operation,issued);
      return data({operation,receipt:issued,replay:false,tool:this.boot});
    });
  }
}
// A fixed local gateway consumes a complete first receipt and returns a 503.
// The job receives no copy of that first receipt.
async function send(env,state){
  const r=await getTool(env).fetch(root+'/issue',{method:'POST',body:JSON.stringify({operation:state.operation})});
  ensure(r.status===200,'bad tool result');
  const ack=await r.json();
  if(state.attempt===1){
    ensure(ack.operation===key&&ack.receipt===1&&!ack.replay,'first effect not confirmed');
    return empty(503);
  }
  return data(ack);
}

export class Job extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.probe=probeNames.find(name=>String(ctx.id)===String(env.JOBS.idFromName(name)));
    if(!this.probe)this.job=activation(ctx.storage.sql);
    this.store=ctx.storage;
    this.env=env;
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    const s=this.store;
    if(this.probe){
      if(path==='/begin'){
        if(await s.get('generation'))return empty(409);
        const due=Date.now()+14000;
        await s.put('generation',1);
        await s.setAlarm(due);
        const armed=await s.getAlarm();
        if(this.probe==='cancel')await s.deleteAlarm();
        await s.deleteAll();
        const erased=(await s.get('generation'))===undefined;
        const after=await s.getAlarm();
        await s.put('generation',2);
        return data({mode:this.probe,due,armed,erased,after,ready:await s.getAlarm(),at:Date.now()});
      }
      if(path==='/inspect'){
        const before=await s.getAlarm();
        await s.deleteAlarm();
        return data({mode:this.probe,before,after:await s.getAlarm(),wake:(await s.get('wake'))??null,
          generation:(await s.get('generation'))??null,at:Date.now()});
      }
      return empty(404);
    }
    if(path==='/replace')return this.ctx.abort('replace synthetic job');
    if(path==='/status'||path==='/inspect'){
      const before=await s.getAlarm();
      if(path==='/inspect'){
        await s.put('closed',true);
        await s.deleteAlarm();
      }
      const record=await s.get('record');
      return data({job:this.job,before,alarm:await s.getAlarm(),state:record?.state??null,
        lost:(await s.get('lost'))??null,failure:(await s.get('failure'))??null,
        history:path==='/inspect'?record?.history??[]:undefined});
    }
    if(path!=='/begin')return empty(404);
    if(await s.get('begun')||await s.get('closed'))return empty(409);
    await s.put('begun',true);
    const initial={state:{revision:0,phase:'New',operation:null,wakeAt:0,attempt:0,receipt:null},history:[]};
    const waiting=await this.decide(initial,0,{kind:'Timer'},'start');
    const stale=await this.decide(waiting,1,{kind:'Approval',subject:'reserve-one',revision:0},'stale');
    const scheduled=await this.decide(stale,1,{kind:'Approval',subject:'reserve-one',revision:1},'approved');
    return data({state:scheduled.state,alarm:await this.store.getAlarm()});
  }
  async decide(record,tick,signal,origin,info=null){
    const {state,history}=record;
    const r=await this.env.BRAIN.fetch('https://managed.invalid/wake',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({state,tick,signal})
    });
    ensure(r.status===200,'decision unavailable');
    const answer=await r.json();
    const d=answer.decision;
    ensure(d.expected===state.revision,'stale decision');
    const entry={origin,job:this.job,info,tick,signal,...answer};
    let phase=state.phase,attempt=state.attempt;
    switch(d.action){
      case 'Ask': phase='Waiting';break;
      case 'Reject': ensure(origin==='stale','unexpected rejection');break;
      case 'Schedule':phase='Pending';break;
      case 'Issue':ensure(origin==='alarm','unexpected issue');attempt++;break;
      case 'Finish':phase='Done';break;
      case 'Reconcile':phase='Review';break;
      default:throw Error('unexpected instruction');
    }
    const next=d.action==='Reject'?state:{revision:state.revision+1,phase,attempt,
      operation:d.operation,wakeAt:d.wakeAt,receipt:d.receipt};
    const committedAt=Date.now();
    // The experiment locally caps work after the second Issue, even on a lost reply.
    const alarm=d.wakeAt===null||attempt>=2?null:committedAt+(d.wakeAt-tick)*3600;
    const updated={state:next,alarm,history:[...history,{...entry,committedAt,alarm}]};
    await this.store.transaction(async tx=>{
      ensure(!await tx.get('closed'),'closed');
      const previous=await tx.get('record');
      ensure((previous?.state.revision??0)===d.expected,'revision conflict');
      await tx.put('record',updated);
      if(alarm===null)await tx.deleteAlarm();
      else await tx.setAlarm(alarm);
    });
    ensure(await this.store.getAlarm()===alarm,'scheduler mismatch');
    return updated;
  }
  async alarm(info){
    const s=this.store;
    const arrived=Date.now();
    try{
      if(this.probe){
        const prev=await s.get('wake');
        await s.put('wake',{count:(prev?.count??0)+1,generation:(await s.get('generation'))??null,
          arrived,isRetry:info.isRetry,retryCount:info.retryCount});
        return;
      }
      const current=await s.get('record');
      if(await s.get('closed')||current?.state.phase!=='Pending'||current.state.attempt>=2)return;
      ensure(!info.isRetry&&current.alarm!==null&&current.alarm<=arrived,'alarm mismatch');
      if(current.state.attempt===1)ensure((await s.get('lost'))?.revision===3,'missing loss');
      const tick=current.state.wakeAt;
      const updated=await this.decide(current,tick,{kind:'Timer'},'alarm',{
        arrived,isRetry:info.isRetry,retryCount:info.retryCount
      });
      ensure(updated.state.attempt===current.state.attempt+1&&updated.state.operation===key,'bad issue');
      const reply=await send(this.env,updated.state);
      if(reply.status===503){
        await s.put('lost',{status:503,revision:updated.state.revision,at:Date.now()});
        return;
      }
      const {operation,receipt,replay,tool}=await reply.json();
      ensure(operation===key&&receipt===1&&replay,'missing replay');
      await this.decide(updated,tick,{kind:'Acknowledged',revision:updated.state.revision,operation,receipt},
        'receipt',{replay,tool});
    }catch{
      // Stop an inconclusive trial, never request another delivery on a test error.
      await s.deleteAlarm().catch(()=>{});
      await s.put('failure',{arrived,retryCount:info.retryCount}).catch(()=>{});
    }
  }
}

async function observe(target,path){
  try{
    const reply=await target.fetch(root+'/'+path);
    if(!reply.ok)return {error:'status',status:reply.status};
    return await reply.json();
  }catch{return {error:'call'};}
}
async function replace(target){
  try{const r=await target.fetch(root+'/replace');await r.body?.cancel();return false;}
  catch{return true;}
}
export default {
  async fetch(req,env){
    const u=new URL(req.url),path=u.pathname.slice(1);
    if(!['GET','POST'].includes(req.method)||(req.body&&req.headers.get('content-length')!=='0')||u.search||!['begin','inspect'].includes(path))return empty(404);
    const out={at:Date.now()};
    try{
      if(path==='begin'){
        out.start=await observe(getJob(env),'begin');
        if(!out.start.error){
          out.probes=await Promise.all(probeNames.map(n=>observe(env.JOBS.getByName(n),'begin')));
          await scheduler.wait(6100);
          out.job=await observe(getJob(env),'status');
          out.tool=await observe(getTool(env),'status');
          out.checked=Date.now();
          const j=out.job,t=out.tool;
          if(j.state?.revision===3&&j.state.phase==='Pending'&&j.state.attempt===1&&j.state.operation===key&&
            j.lost?.status===503&&j.lost.revision===3&&!j.failure&&j.alarm-out.checked>=11000&&
            t.issued===1&&t.receipts===1&&t.requests===1){
            out.replacedTool=await replace(getTool(env));
            if(j.alarm-Date.now()>=10000)out.replacedJob=await replace(getJob(env));
          }
        }
      }else{
        out.job=await observe(getJob(env),'inspect');
        out.tool=await observe(getTool(env),'inspect');
        out.probes=await Promise.all(probeNames.map(n=>observe(env.JOBS.getByName(n),'inspect')));
      }
    }catch{out.error='incomplete';}
    out.end=Date.now();
    return data(out);
  }
};
