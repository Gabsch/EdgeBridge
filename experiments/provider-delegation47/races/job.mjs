import {DurableObject} from 'cloudflare:workers';
export {Tool} from './prior.mjs';
const root='https://trial.invalid/';
const data=x=>Response.json(x);
const timer={kind:'Timer'};
const approval={kind:'Approval',subject:'reserve-one',revision:1};
const operation='job7/1/reserve-one';
const operator={kind:'RequestReview',operation,revision:4};
const initial={revision:0,phase:'New',operation:null,wakeAt:null,attempt:0,proofRevision:null,
 deadline:null,lookupStarted:false,receipt:null};
const check=(condition,text)=>{if(!condition)throw Error(text);};
const names=['crossing','early','proof-first','timer-first','review-first'];
const q=JSON.stringify;

export class Job extends DurableObject {
 constructor(ctx,env){
  super(ctx,env);
  this.sql=ctx.storage.sql;
  this.sql.exec('CREATE TABLE IF NOT EXISTS job(id INTEGER PRIMARY KEY, rev INTEGER, anchor INTEGER, cutoff INTEGER, payload TEXT, proof TEXT)');
  this.sql.exec('CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY, stage TEXT, actor TEXT, payload TEXT)');
 }
 log(stage,actor,details){
  this.sql.exec('INSERT INTO audit(stage,actor,payload) VALUES(?,?,?)',stage,actor,q(details));
 }
 read(){
  const row=this.sql.exec('SELECT * FROM job WHERE id=1').one();
  const state=JSON.parse(row.payload);
  check(state.revision===row.rev&&state.deadline===row.cutoff,'inconsistent job');
  return {state,anchor:row.anchor,proof:JSON.parse(row.proof)};
 }
 async managed(state,tick,signal,pair=false){
  const res=await this.env.BRAIN.fetch(root+'wake',{method:'POST',
    headers:{'content-type':'application/json','x-pair':pair?'yes':'no'},body:q({state,tick,signal})});
  check(res.status===200,'managed status');
  const reply=await res.json();
  check(reply.decision.expected===state.revision,'managed revision');
  return {tick,signal,...reply};
 }
 async seed(mode){
  check(this.sql.exec('SELECT count(*) n FROM job').one().n===0,'already seeded');
  let state=initial,proof;
  const calls=[];
  // Controlled logical prefix. Real C# creates revision 4 and its deadline.
  // Align the test clock with that revision's scheduled wake only after setup.
  for(const [tick,signal] of [[0,timer],[1,approval],[251,timer],[551,timer]]){
   const answer=await this.managed(state,tick,signal);
   state=answer.decision.next;
   if(answer.decision.action==='Issue'){
    const request={operation:state.operation,revision:state.proofRevision};
    const r=await this.env.TOOLS.getByName(mode).fetch(root+'issue',{method:'POST',body:q(request)});
    const {operation:key,revision,receipt,replay}=await r.json();
    check(key===operation&&revision===state.revision&&receipt===1&&replay===(revision===4),'receiver mismatch');
    answer.tool={revision,receipt,replay};
    proof={kind:'Acknowledged',operation:key,revision,receipt};
   }
   calls.push(answer);
  }
  check(state.revision===4&&state.wakeAt===851&&state.deadline===4251,'unexpected setup');
  this.ctx.storage.transactionSync(()=>{
   this.sql.exec('INSERT INTO job VALUES(1,?,?,?,?,?)',state.revision,Date.now()-state.wakeAt,state.deadline,q(state),q(proof));
   this.log('seed','setup',{calls});
  });
  return data(state);
 }
 async waitFor(stage,count){
  for(let n=0;n<2000;n++){
   if(this.sql.exec('SELECT count(*) n FROM audit WHERE stage=?',stage).one().n>=count)return;
   await scheduler.wait(2);
  }
  throw Error('missing peer');
 }
 write(actor,answer,stage){
  return this.ctx.storage.transactionSync(()=>{
   const {state:before,anchor}=this.read();
   const {action,next,expected}=answer.decision;
   const at=Date.now()-anchor;
   // The decisive check happens against the current row, including its
   // deadline, without yielding between sample and conditional update.
   const changed=this.sql.exec(
    'UPDATE job SET rev=?,payload=? WHERE id=1 AND rev=? AND (?=0 OR cutoff>?)',
    next.revision,q(next),expected,Number(action==='Finish'),at).rowsWritten;
   const reason=changed===1?'committed':before.revision!==expected?'stale':'expired';
   check(changed===1||reason==='stale'||(action==='Finish'&&at>=before.deadline),'unexpected zero writes');
   const after=this.read().state;
   this.log(stage,actor,{at,expected,action,before:before.revision,after:after.revision,changed,reason});
   return reason;
  });
 }
 async enter(mode,actor){
  const pair=mode.endsWith('first');
  const {state,anchor,proof}=this.read();
  const signal=actor==='proof'?proof:actor==='timer'?timer:operator;
  const tick=Date.now()-anchor;
  check(state.revision===4&&tick>=state.wakeAt&&tick<state.deadline,'trial started outside window');
  this.log('read',actor,{tick,revision:state.revision});
  const answer=await this.managed(state,tick,signal,pair);
  const ready=Date.now()-anchor;
  check(ready<state.deadline,'decision missed window');
  this.log('prepared',actor,{ready,...answer});
  if(pair){
   await this.waitFor('prepared',2);
   if(!mode.startsWith(actor+'-'))await this.waitFor('write',1);
  }
  if(mode==='crossing'){
   // The actual managed decision is ready. Keep it until the cutoff passes.
   await scheduler.wait(Math.max(0,state.deadline-ready)+100);
  }
  const reason=this.write(actor,answer,'write');
  if(reason!=='committed'){
   const fresh=this.read().state;
   const again=await this.managed(fresh,Date.now()-anchor,signal);
   this.log('fresh',actor,again);
   if(again.decision.next.revision!==fresh.revision){
    check(this.write(actor,again,'retry')==='committed','failed retry');
   }else check(q(again.decision.next)===q(fresh),'unexpected mutation');
  }
  return data({actor,reason});
 }
 async counterchecks(){
  const {state,proof,anchor}=this.read();
  for(const [name,signal] of [['duplicate',proof],['timer',timer]]){
   const response=await this.managed(state,Date.now()-anchor,signal);
   check(q(response.decision.next)===q(state),'terminal state changed');
   this.log('check',name,response);
  }
  return data(this.read().state);
 }
 async fetch(req){
  const [,mode,actor]=new URL(req.url).pathname.split('/');
  check(names.includes(mode),'mode');
  if(actor==='start')return this.seed(mode);
  if(actor==='check')return this.counterchecks();
  if(actor==='status'){
   const history=this.sql.exec('SELECT * FROM audit ORDER BY seq').toArray().map(
    ({seq,stage,actor,payload})=>({seq,stage,actor,...JSON.parse(payload)}));
   const res=await this.env.TOOLS.getByName(mode).fetch(root+'status');
   const {calls,units,receipts}=await res.json();
   return data({history,state:this.read().state,tool:{calls,units,receipts}});
  }
  check(['proof','timer','review'].includes(actor),'actor');
  return this.enter(mode,actor);
 }
}
export default {
 async fetch(req,env){
  const mode=new URL(req.url).pathname.split('/')[1];
  check(names.includes(mode),'unknown mode');
  return env.JOBS.getByName(mode).fetch(req);
 }
};
