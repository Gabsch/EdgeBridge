import {DurableObject} from 'cloudflare:workers';
const root='https://local.invalid';
const empty=status=>new Response(null,{status});
const data=value=>Response.json(value);
const tickMs=340;
const key='job7/1/reserve-one';
function ensure(condition,reason){if(!condition)throw Error(reason);}
const getJob=env=>env.JOBS.getByName('job7');
const getTool=env=>env.TOOLS.getByName('one-resource');

export class Tool extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.boot=crypto.randomUUID();
    this.mode=env.MODE;
    this.recorded=env.MODE!=='ordinary';
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS total(id INTEGER PRIMARY KEY,calls INTEGER,issued INTEGER)');
    this.sql.exec('INSERT OR IGNORE INTO total VALUES(1,0,0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS receipts(operation TEXT PRIMARY KEY,receipt INTEGER)');
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/status')return data({tool:this.boot,...this.sql.exec(
      'SELECT calls,issued,(SELECT count(*) FROM receipts) receipts FROM total WHERE id=1').one()});
    if(path==='/lookup'&&req.method==='GET'){
      const operation=new URL(req.url).searchParams.get('operation');
      if(operation!==key)return empty(400);
      if(this.mode==='unavailable')return empty(503);
      const [old]=this.sql.exec('SELECT receipt FROM receipts WHERE operation=?',operation);
      return old?data({operation,receipt:old.receipt}):empty(404);
    }
    if(path!=='/issue'||req.method!=='POST')return empty(404);
    const {operation}=await req.json();
    ensure(operation===key,'unknown instruction');
    return this.ctx.storage.transactionSync(()=>{
      this.sql.exec('UPDATE total SET calls=calls+1 WHERE id=1');
      const [old]=this.sql.exec('SELECT receipt FROM receipts WHERE operation=?',operation);
      if(old)return data({operation,receipt:old.receipt,replay:true,tool:this.boot});
      const {issued}=this.sql.exec('UPDATE total SET issued=issued+1 WHERE id=1 RETURNING issued').one();
      if(this.recorded)this.sql.exec('INSERT INTO receipts VALUES(?,?)',operation,issued);
      return data({operation,receipt:issued,replay:false,tool:this.boot});
    });
  }
}

// These two identical failures can originate before or after a commit.
// The coordinator receives no direct receipt on either attempt.
async function send(env,state){
  if(env.MODE!=='dropped'){
    const r=await getTool(env).fetch(root+'/issue',{method:'POST',body:JSON.stringify({operation:state.operation})});
    ensure(r.status===200,'bad tool result');
    const ack=await r.json();
    const replay=state.attempt===2 && env.MODE!=='ordinary';
    ensure(ack.operation===key&&ack.receipt===(replay?1:state.attempt)&&ack.replay===replay,'wrong hidden reply');
  }
  return empty(503);
}
async function lookup(env,state){
  const r=await getTool(env).fetch(root+'/lookup?operation='+encodeURIComponent(state.operation));
  if(r.status!==200){
    ensure([404,503].includes(r.status)&&await r.text()==='','unexpected lookup failure');
    return {status:r.status};
  }
  const {operation,receipt}=await r.json();
  ensure(operation===state.operation&&Number.isSafeInteger(receipt)&&receipt>0,'wrong proof');
  return {status:200,operation,receipt};
}

export class Job extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.job=crypto.randomUUID();
    this.store=ctx.storage;
    this.env=env;
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/status')return data({job:this.job,alarm:await this.store.getAlarm(),
      record:await this.store.get('record'),lost:await this.store.get('lost'),completion:await this.store.get('completion')});
    if(path!=='/begin')return empty(404);
    if(await this.store.get('record'))return empty(409);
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
      case 'Reject': case 'Wait':break;
      case 'Schedule':phase='Pending';break;
      case 'Issue':ensure(origin==='alarm','unexpected issue');attempt++;break;
      case 'Finish':phase='Done';break;
      case 'Reconcile':phase='Review';break;
      default:throw Error('unexpected instruction');
    }
    const stay=d.action==='Reject'||d.action==='Wait';
    const next=stay?state:{revision:state.revision+1,phase,attempt,
      operation:d.operation,wakeAt:d.wakeAt,receipt:d.receipt};
    const sampled=Date.now();
    const alarm=stay?record.alarm:d.wakeAt===null?null:sampled+(d.wakeAt-tick)*tickMs;
    const updated={state:next,alarm,history:[...history,{...entry,sampled,alarm}]};
    await this.store.transaction(async tx=>{
      const previous=await tx.get('record');
      ensure((previous?.state.revision??0)===d.expected,'revision conflict');
      await tx.put('record',updated);
      // A stale event during the third alarm must not rearm the elapsed deadline.
      if(stay)return;
      if(alarm===null)await tx.deleteAlarm();
      else await tx.setAlarm(alarm);
    });
    if(!stay)ensure(await this.store.getAlarm()===alarm,'scheduler mismatch');
    return updated;
  }
  async alarm(info){
    const entry={arrived:Date.now(),isRetry:info.isRetry,retryCount:info.retryCount};
    const current=await this.store.get('record');
    if(current.state.phase!=='Pending')return;
    const tick=current.state.wakeAt;
    if(current.state.attempt<2){
      const updated=await this.decide(current,tick,{kind:'Timer'},'alarm',entry);
      const reply=await send(this.env,updated.state);
      ensure(reply.status===503&&await reply.text()==='','unexpected gateway result');
      const lost=await this.store.get('lost')??[];
      await this.store.put('lost',[...lost,{status:503,revision:updated.state.revision,at:Date.now()}]);
      return;
    }
    // Same C# binary in all runs. Vary only the evidence available at the wake
    // and whether the receipt is checked before or after entering Review.
    let record=current;
    const late=this.env.MODE==='late';
    if(late)record=await this.decide(current,tick,{kind:'Timer'},'alarm',entry);
    const phaseAtLookup=record.state.phase;
    const proof=await lookup(this.env,record.state);
    const checkedAt=Date.now();
    if(proof.status===200){
      const valid={kind:'Acknowledged',revision:record.state.revision,operation:proof.operation,receipt:proof.receipt};
      if(!late){
        record=await this.decide(record,tick,{...valid,revision:valid.revision-1},'stale-receipt');
        record=await this.decide(record,tick,{...valid,operation:'job7/1/other'},'other-operation');
      }
      record=await this.decide(record,tick,valid,late?'late-receipt':'receipt');
      // Identical signal, including its original revision and receipt.
      record=await this.decide(record,tick,valid,'duplicate');
    }else if(!late)record=await this.decide(record,tick,{kind:'Timer'},'alarm',entry);
    record=await this.decide(record,tick,{kind:'Timer'},'terminal-timer');
    await this.store.put('completion',{entry,phaseAtLookup,proof,checkedAt,at:Date.now()});
  }
}

export default {
  async fetch(req,env){
    const path=new URL(req.url).pathname;
    if(path==='/begin')return getJob(env).fetch(root+'/begin',{method:'POST'});
    if(path==='/job')return getJob(env).fetch(root+'/status');
    if(path==='/tool')return getTool(env).fetch(root+'/status');
    return empty(404);
  }
};
