import {DurableObject} from 'cloudflare:workers';
const root='https://local.invalid';
const empty=status=>new Response(null,{status});
const data=value=>Response.json(value);
const operation='job7/1/reserve-one';
function ensure(condition,reason){if(!condition)throw Error(reason);}
const getJob=env=>env.JOBS.getByName('job7');
const getTool=env=>env.TOOLS.getByName('one-resource');
const timer={kind:'Timer'};

// Synthetic receiver. An attempt's revision is echoed on its own envelope.
// The operation and effect receipt remain stable across both issue attempts.
export class Tool extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.boot=crypto.randomUUID();
    this.mode=env.MODE;
    this.sql=ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS total(id INTEGER PRIMARY KEY,calls INTEGER,units INTEGER)');
    this.sql.exec('INSERT OR IGNORE INTO total VALUES(1,0,0)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS receipts(operation TEXT PRIMARY KEY,receipt INTEGER)');
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/status')return data({tool:this.boot,...this.sql.exec(
      'SELECT calls,units,(SELECT count(*) FROM receipts) receipts FROM total WHERE id=1').one()});
    if(path==='/lookup'&&req.method==='GET'){
      const q=new URL(req.url).searchParams;
      const revision=Number(q.get('revision'));
      if(q.get('operation')!==operation||revision!==4)return empty(400);
      if(this.mode==='unavailable')return empty(503);
      const [old]=this.sql.exec('SELECT receipt FROM receipts WHERE operation=?',operation);
      return old?data({operation,revision,receipt:old.receipt}):empty(404);
    }
    if(path!=='/issue'||req.method!=='POST')return empty(404);
    const input=await req.json();
    ensure(input.operation===operation&&[3,4].includes(input.revision),'unknown instruction');
    return this.ctx.storage.transactionSync(()=>{
      this.sql.exec('UPDATE total SET calls=calls+1 WHERE id=1');
      const [row]=this.sql.exec('SELECT receipt FROM receipts WHERE operation=?',operation);
      if(row)return data({...input,receipt:row.receipt,replay:true});
      const {units}=this.sql.exec('UPDATE total SET units=units+1 WHERE id=1 RETURNING units').one();
      this.sql.exec('INSERT INTO receipts VALUES(?,?)',operation,units);
      return data({...input,receipt:units,replay:false});
    });
  }
}

export class Job extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.job=crypto.randomUUID();
    this.store=ctx.storage;
    this.env=env;
    this.mode=env.MODE;
  }
  async fetch(req){
    const path=new URL(req.url).pathname;
    if(path==='/status'){
      const {anchor,state,history,alarms,issues,lookups,complete}=await this.store.get('record');
      const clock=await this.store.getAlarm();
      return data({job:this.job,state,history,alarms,issues,lookups,complete,
        alarm:clock===null?null:clock-anchor,now:Date.now()-anchor});
    }
    if(path!=='/begin'||req.method!=='POST')return empty(404);
    if(await this.store.get('record'))return empty(409);
    const state={revision:0,phase:'New',operation:null,wakeAt:null,attempt:0,proofRevision:null,
      deadline:null,lookupStarted:false,receipt:null};
    const initial={anchor:Date.now(),state,history:[],alarms:[],issues:[],lookups:[],complete:null};
    await this.store.put('record',initial);
    await this.apply('start',timer);
    await this.apply('stale-approval',{kind:'Approval',subject:'reserve-one',revision:0});
    const result=await this.apply('approval',{kind:'Approval',subject:'reserve-one',revision:1});
    return data({state:result});
  }

  async prepare(origin,signal,base,tick=Date.now()-base.anchor){
    const r=await this.env.BRAIN.fetch('https://managed.invalid/wake',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({state:base.state,tick,signal})
    });
    ensure(r.status===200,'decision unavailable');
    const answer=await r.json();
    ensure(answer.decision.expected===base.state.revision,'unexpected decision base');
    return {origin,job:this.job,tick,signal,...answer};
  }

  // Never reuse a decision computed on a superseded snapshot. The receipt
  // itself is immutable, so the loser can ask C# again on the latest state.
  async commit(entry){
    return this.store.transaction(async tx=>{
      const record=await tx.get('record');
      const at=Date.now()-record.anchor;
      const {expected,action,next}=entry.decision;
      const current=record.state.revision;
      const accepted=current===expected;
      record.history.push({...entry,current,accepted,at});
      if(accepted){
        if(action==='Finish'&&next.deadline!==null&&at>=next.deadline)
          throw Error('finish crossed deadline during the call');
        if(next.revision!==current){
          ensure(next.revision===current+1,'revision jump');
          record.state=next;
          if(next.wakeAt===null)await tx.deleteAlarm();
          else await tx.setAlarm(record.anchor+next.wakeAt);
        }
      }
      await tx.put('record',record);
      return {accepted,state:record.state};
    });
  }
  async apply(origin,signal,tick){
    const base=await this.store.get('record');
    const r=await this.commit(await this.prepare(origin,signal,base,tick));
    ensure(r.accepted,'unexpected conflict');
    return r.state;
  }
  async log(field,row){
    const r=await this.store.get('record');
    const time=Date.now()-r.anchor;
    if(field==='complete')r.complete=time;
    else r[field].push({...row,time});
    await this.store.put('record',r);
  }
  async settled(proof=null){
    if(proof)await this.apply('duplicate',proof);
    await this.apply('terminal-timer',timer);
    await this.log('complete');
  }
  async issue(state){
    const request={operation:state.operation,revision:state.proofRevision};
    let proof=null;
    if(this.mode!=='missing'){
      const response=await getTool(this.env).fetch(root+'/issue',{method:'POST',body:JSON.stringify(request)});
      ensure(response.status===200,'issue failed');
      const {replay,...ack}=await response.json();
      ensure(ack.operation===operation&&ack.revision===request.revision&&ack.receipt===1&&
        replay===(state.attempt===2),'unexpected tool receipt');
      proof={kind:'Acknowledged',...ack};
      // Synthetic delayed-delivery mailbox, independent of the C# snapshot.
      await this.store.put('delayed',proof);
    }
    await this.log('issues',{...request,outcome:this.mode==='immediate'?'delivered':'unknown'});
    if(this.mode==='immediate'){
      await this.apply('immediate',proof);
      await this.settled(proof);
    }
  }
  async readOnly(state){
    const q=new URLSearchParams({operation:state.operation,revision:String(state.proofRevision)});
    const r=await getTool(this.env).fetch(root+'/lookup?'+q);
    ensure([200,404,503].includes(r.status),'lookup failed');
    await this.log('lookups',{status:r.status,operation:state.operation,revision:state.proofRevision});
    if(r.status===200){
      const ack=await r.json();
      ensure(ack.operation===state.operation&&ack.revision===state.proofRevision&&ack.receipt===1,'invalid receipt');
      const proof={kind:'Acknowledged',...ack};
      if(['lost','boundary'].includes(this.mode)){
        // Lose the lookup response. A separate original acknowledgement can
        // still arrive at or after the cutoff.
        return;
      }
      await this.apply('lookup-reply',proof);
      await this.settled(proof);
      return;
    }
    ensure(await r.text()==='','unexpected error payload');
    const failure={kind:r.status===404?'Missing':'Unavailable',operation:state.operation,revision:state.proofRevision};
    await this.apply('lookup-failed',failure);
    const proof=await this.store.get('delayed');
    if(proof)await this.apply('after-stop',proof);
    await this.settled();
  }
  async race(base){
    const proof=await this.store.get('delayed');
    const tick=Date.now()-base.anchor;
    const a=await this.prepare('same-snapshot-proof',proof,base,tick);
    const b=await this.prepare('same-snapshot-timer',timer,base,tick);
    const [winner,loser]=this.mode==='proof-first'?[a,b]:[b,a];
    ensure((await this.commit(winner)).accepted,'first commit failed');
    ensure(!(await this.commit(loser)).accepted,'obsolete write succeeded');
    if(this.mode==='timer-first'){
      await this.apply('wrong-operation',{...proof,operation:'job7/1/other'});
      await this.apply('previous-issue',{...proof,revision:3});
      await this.apply('state-as-proof',{...proof,revision:5});
      await this.apply('empty-receipt',{...proof,receipt:0});
    }
    await this.apply('re-evaluate',loser.signal);
    await this.settled(proof);
  }
  async alarm(info){
    const r=await this.store.get('record');
    const s=r.state;
    const arrived=Date.now()-r.anchor;
    await this.log('alarms',{job:this.job,arrived,due:s.wakeAt,retryCount:info.retryCount,isRetry:info.isRetry});
    ensure(s.wakeAt!==null&&arrived>=s.wakeAt,'unexpected alarm');
    if(s.phase==='Pending'&&s.attempt===2&&['timer-first','proof-first'].includes(this.mode))
      return this.race(r);
    const proof=await this.store.get('delayed');
    if(s.phase==='Reconciling'&&this.mode==='boundary'&&s.lookupStarted){
      // Exact logical boundary, driven by a real due alarm.
      await this.apply('at-deadline',proof,s.deadline);
      return this.settled(proof);
    }
    const next=await this.apply('alarm',timer);
    if(next.phase==='Pending'&&next.attempt>s.attempt)return this.issue(next);
    if(next.phase==='Review'){
      if(proof)await this.apply('after-stop',proof);
      return this.settled();
    }
    if(next.phase==='Reconciling'&&next.lookupStarted)return this.readOnly(next);
    if(next.phase==='Reconciling'&&this.mode==='human'){
      const stop={kind:'RequestReview',operation:next.operation,revision:next.revision};
      await this.apply('stale-review',{...stop,revision:stop.revision-1});
      await this.apply('operator',stop);
      await this.apply('after-stop',proof);
      await this.settled(proof);
    }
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
