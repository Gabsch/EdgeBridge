import {DurableObject} from 'cloudflare:workers';

export class Timer extends DurableObject {
  async inspect() {
    const s = this.ctx.storage;
    const table = s.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='job'").toArray();
    const generation = table.length ? s.sql.exec("SELECT generation FROM job").one().generation : null;
    const token = (await s.get('token')) ?? null;
    const alarm = await s.getAlarm();
    const wake = (await s.get('wake')) ?? null;
    return {generation,token,alarm,wake};
  }

  async write(generation) {
    const s = this.ctx.storage;
    s.sql.exec("CREATE TABLE job(generation INTEGER NOT NULL)");
    s.sql.exec("INSERT INTO job VALUES (?)",generation);
    await s.put('token',generation);
  }

  async alarm(info) {
    const s = this.ctx.storage;
    const {generation, token, wake} = await this.inspect();
    // A diagnostic only. No tool operation is run, even if a different job is present.
    await s.put('wake',{count:(wake?.count??0)+1,generation,token,at:Date.now(),
      retryCount:info.retryCount,isRetry:info.isRetry});
  }

  async fetch(r) {
    const s = this.ctx.storage;
    if(r.method==='GET')return Response.json(await this.inspect());
    const {mode, due} = await r.json();
    await this.write(1);
    await s.setAlarm(due);
    const armed = await this.inspect();
    if(mode==='cancel'||mode==='clear')await s.deleteAlarm();
    if(mode==='erase'||mode==='reuse'||mode==='clear')await s.deleteAll();
    const after = await this.inspect();
    if(mode==='reuse')await this.write(2);
    return Response.json({armed,after,ready:await this.inspect()});
  }
}

export default {
  async fetch(req,env){
    const mode=new URL(req.url).pathname.slice(1);
    if(!['keep','cancel','erase','clear','reuse'].includes(mode))return new Response(null,{status:404});
    const id=env.TIMER.idFromName(mode);
    return env.TIMER.get(id).fetch(req);
  }
};
