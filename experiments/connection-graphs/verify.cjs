'use strict';
const assert = require('node:assert/strict');
const {spawn,execFileSync} = require('node:child_process');
const {readFileSync, readdirSync} = require('node:fs');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const {chromium} = require('playwright');

const root = 'Browser/bin/Release/net10.0/publish/wwwroot/_framework/';
const origin = 'http://127.0.0.1:39147';
let stage = 'init';

// The client uses its own HTTP abstraction. Keep the client's wire payload
// opaque, forwarding only the method, relative target and text to TestServer.
async function bridge(page,invoke) {
  await page.exposeFunction('invokeHost',invoke);
  await page.evaluate(()=>{
    window.api={
      Send: (...args)=>invokeHost(...args),
      Abort: id=>invokeHost(id,'abort'),
      Sample: ()=>invokeHost(0,'sample')
    };
  });
}

async function native(page,mode) {
  const child = spawn('dotnet',['Native/bin/Release/net10.0/Native.dll',mode],{stdio:['pipe','pipe','ignore']});
  const done = once(child,'close');
  const stop = async()=>{ child.kill('SIGKILL'); await done; };
  const lines = createInterface({input:child.stdout});
  const pending = new Map();
  let ready;
  const started = new Promise(resolve=>{ready=resolve});
  lines.on('line',line=>{
    if (line==='ready') return ready();
    const [id,body] = line.split('\t');
    const resolve = pending.get(id);
    if (!resolve) return;
    pending.delete(id);
    resolve(Buffer.from(body,'base64').toString('utf8'));
  });
  const call = (id,method,path='',body='') => new Promise(resolve=>{
    if(method==='abort') resolve();
    else pending.set(String(id),resolve);
    child.stdin.write([id,method,path,Buffer.from(body).toString('base64')].join('\t')+'\n');
  });
  const timer=setTimeout(()=>child.kill('SIGKILL'),15000);
  try {
    await Promise.race([started,done.then(()=>{throw Error('Native launch')})]);
    await bridge(page,call);
    return stop;
  } catch(e) { await stop(); throw e; }
  finally {clearTimeout(timer)}
}

async function run(browser,host,mode,order) {
  const page=await browser.newPage();
  let stop, rejected=0;
  try {
    stage=host+' '+mode+' load';

    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if (u.origin===origin && u.pathname==='/')
        return route.fulfill({contentType:'text/html',body:'<!doctype html><title>TestServer</title>'});
      if (u.origin===origin && /^\/_framework\/[a-zA-Z0-9._-]+\.(js|wasm|json)$/.test(u.pathname)) {
        const name=u.pathname.split('/').pop();
        const type=name.endsWith('.js')?'text/javascript':name.endsWith('.wasm')?'application/wasm':'application/json';
        return route.fulfill({contentType:type,body:readFileSync(root+name)});
      }
      rejected++;
      return route.abort();
    });
    await page.goto(origin+'/');
    await page.addScriptTag({path:'package/dist/browser/signalr.min.js'});
    if (host==='native') stop=await native(page,mode);
    else if(host==='plain' || host==='node'){
      const {worker}=await import('./workerd.mjs');
      const w=await worker(root,host==='node',mode);
      stop=w.stop;
      await bridge(page,w.invoke);
    }
    else await page.evaluate(async mode=>{
      const {dotnet} = await import('/_framework/dotnet.js');
      const runtime=await dotnet.create();
      const code=await runtime.runMain('MonoLab.dll',[mode]);
      if (code!==0) throw Error('startup failed');
      window.api=(await runtime.getAssemblyExports('MonoLab.dll')).Graph.Probe;
    }, mode);
    stage=host+' '+mode+' baseline';
    const sample=async()=>{
      const text=await page.evaluate(()=>api.Sample());
      return Object.fromEntries(text.split(',').filter(Boolean).map(p=>{
        const [name,value]=p.split('=');
        assert.match(name,/^[a-zA-Z]+$/);
        assert.match(value,/^[0-9]+$/);
        return [name,Number(value)];
      }));
    };
    const baseline=await sample();
    assert.equal(baseline.opened,0);
    await page.evaluate(()=>{
      const s=window.signalR;
      let id=0;
      window.counts={negotiate:0,polls:0,deletes:0};
      class Adapter extends s.HttpClient {
        async send(req) {
          const u=new URL(req.url);
          const method=req.method;
          if(u.origin!==location.origin || !['/probe','/probe/negotiate'].includes(u.pathname) ||
            !['GET','POST','DELETE'].includes(method) || (req.content && typeof req.content!=='string'))
            throw Error('Unexpected request');
          const n=++id;
          const signal=req.abortSignal;
          if(signal?.aborted)throw new s.AbortError();
          if(signal)signal.onabort=()=>api.Abort(n);
          const slot=method==='GET' && u.searchParams.get('slot');
          if (slot) window.polling[slot]++;
          let result;
          try {
            result=await api.Send(n,method,u.pathname+u.search,req.content||'');
          } finally {
            if (slot) window.polling[slot]--;
            if (signal) signal.onabort=null;
          }
          if (result==='aborted')throw new s.AbortError();
          const code=Number(result.slice(0,3));
          if (result[3]!=='\n' || !Number.isInteger(code))throw Error('Bad TestServer response');
          if (method==='POST' && u.pathname==='/probe/negotiate' && code===200) {
            counts.negotiate++;
            if (window.negotiated) await window.negotiated();
          }
          if (method==='GET' && code===200)counts.polls++;
          if (method==='DELETE' && code===202)counts.deletes++;
          return new s.HttpResponse(code,'',result.slice(4));
        }
      }
      window.makeHub=url=>new s.HubConnectionBuilder().withUrl(url,
        {transport:s.HttpTransportType.LongPolling,httpClient:new Adapter()}).build();
      window.connect=async()=>{
        window.hub=makeHub('/probe');
        await hub.start();
        return await hub.invoke('Check');
      };
      window.stopHub=async()=>{await hub.stop();window.hub=null};
    });
    function record(counts,samples) {
      assert.equal(rejected,0);
      const series={};
      for (const key of Object.keys(samples[0])) series[key]=samples.map(s=>s[key]);
      console.log(JSON.stringify({host,mode,order,counts,series}));
    }
    if (order) {
      stage=host+' '+mode+' stop '+order;
      const {counts,samples}=await require('./overlap.cjs')(page,sample,mode,order);
      return record(counts,samples);
    }
    const samples=[];
    for (let i=1;i<=5;i++) {
      stage=host+' '+mode+' connect '+i;
      assert.equal(await page.evaluate(()=>connect()),String(i));
      stage=host+' '+mode+' stop '+i;
      await page.evaluate(()=>stopHub());
      stage=host+' '+mode+' sample '+i;
      let s;
      for(let j=0;j<20;j++){
        await new Promise(resolve=>setTimeout(resolve,50));
        s=await sample();
        if (s.closed===i && s.disposed===i && s.active===0)break;
      }
      assert.equal(s.opened,i);
      assert.equal(s.closed,i);
      assert.equal(s.disposed,i);
      assert.equal(s.active,0);
      assert.equal(s.sentinel,0);
      assert.equal(s.starts,i);
      if ('owners' in s) assert.equal(s.owners,0);
      assert(s.stops<=s.starts);
      for(const field of ['connection','clone','provider','stamp','firstItem','hub'])
        assert(s[field]>=0 && s[field]<=i);
      // The uninstrumented server and direct controls must remove all five.
      if (['test','fetch','wrapped'].includes(mode)) assert.equal(s.stops,i);
      samples.push(s);
    }
    const counts=await page.evaluate(()=>counts);
    assert.equal(counts.negotiate,5);
    assert.equal(counts.deletes,5);
    assert(counts.polls>=5);
    record(counts,samples);
  } finally {if(stop)await stop(); await page.close()}
}

async function main(){
  const files=readdirSync(root);
  const controls=files.some(s=>s.includes('EdgeBridge.'));
  assert.equal(controls,process.env.TESTSERVER_ONLY!=='1');
  assert(files.some(name=>name.startsWith('Microsoft.AspNetCore.TestHost.')));
  assert(!files.some(name=>name.includes('Kestrel')));
  const browser=await chromium.launch({executablePath:process.env.HUB_CHROMIUM});
  try {
    console.log(JSON.stringify({chromium:browser.version(),node:process.version,controls,
      sdk:execFileSync('dotnet',['--version'],{encoding:'utf8'}).trim(),
      workerd:execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim().split('\n'),
      playwright:require('playwright/package.json').version,
      signalR:require(process.cwd()+'/package/package.json').version}));
    const overlap=process.env.OVERLAP==='1';
    if(overlap) assert(controls);
    const hosts=overlap?['browser','plain','node']:['native','browser','plain','node'];
    const modes=overlap?['observe','delete','first-a','first-b','first','stock-first']:
      controls?['test','fetch','wrapped','scheduled','observe','first','delete','both','stock-first']:['test'];
    const orders=overlap?['AB','BA']:[undefined];
    for(const host of hosts)for(const mode of modes)for(const order of orders){
      if(host==='native' && !['test','fetch','wrapped'].includes(mode))continue;
      let watchdog;
      try {
        await Promise.race([run(browser,host,mode,order),new Promise((_,reject)=>{
          watchdog=setTimeout(()=>reject(Error('Trial deadline elapsed')),30000);
        })]);
      } finally {clearTimeout(watchdog)}
    }
  } finally {await browser.close()}
}
main().catch(e=>{console.error(stage,e.name,e.stack?.match(/(?:verify|overlap)\.cjs:\d+:\d+/)?.[0]); process.exitCode=1});
