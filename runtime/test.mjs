function assert(ok, message){ if (!ok) throw Error(message); }
export default {
  async test(controller,env) {
    const call = async (input, asyncTest) => {
      const r = await env.LAB.fetch('https://probe.invalid/'+(asyncTest?'async':'sync')+'?q='+input);
      const text = await r.text();
      assert(r.status === 200,'HTTP ' + r.status + ': ' + text.slice(0,200));
      const data = JSON.parse(text);
      const expected = [...(input+(asyncTest?'7':''))].reverse().join('').toUpperCase();
      assert(data.framework === '.NET 10.0.16' && data.rid === 'browser-wasm' && data.architecture==='Wasm','runtime');
      assert(data.asyncTest===asyncTest && data.input===input && data.output===expected,'crossed responses');
      return data;
    };
    const cold=await Promise.all([call('Hello42',false),call('Astra',true)]);
    console.log(JSON.stringify(cold));
    const warm=await Promise.all(Array.from({length:16},(_,i)=>call('test'+i,true)));
    const replies=[...cold,...warm];
    assert(new Set(replies.map(d=>d.assemblyId)).size===1,'unstable assembly');
    assert(new Set(replies.map(d=>d.seq)).size===18,'expected distinct calls in one local isolate');
    console.log('18 correct results including 16 parallel warm calls');
    const verify = await env.LAB.fetch('https://probe.invalid/verify?q=Sol62');
    const report = await verify.json();
    console.log("end-to-end",JSON.stringify(report));
    assert(report.output==="26LOS" && report.asyncOutput==="726LOS","integrated output");
    assert(verify.status===200 && report.assemblyId===cold[0].assemblyId,'verification identity');
    assert(env.MODE==='mono' || env.MODE==='aspnet','missing test mode');
    if(env.MODE==='mono') {
      assert(report.route===null,'unexpected ASP.NET Core route');
    } else {
      assert(report.route?.status===200 && report.route.disposals===1 &&
        report.route.input===report.input && report.route.output===report.asyncOutput &&
        Number.isSafeInteger(report.route.scope) && report.route.scope>0,'missing or invalid ASP.NET Core route');
      const http=async (input)=>{
        const res=await env.LAB.fetch('https://probe.invalid/api/probe/'+input);
        const data=await res.json();
        assert(res.status===200 && data.input===input && data.output==='7'+[...input].reverse().join('').toUpperCase(),'ASP.NET output');
        assert(res.headers.get('X-Probe-Scope')===String(data.scope) && res.headers.get('X-Probe-Disposals')==='1','scope lifecycle');
        return data.scope;
      };
      const scopes = await Promise.all(Array.from({length:16},(_,i)=>http('Route'+i)));
      assert(new Set(scopes).size===16,'shared request scope');
      const miss=await env.LAB.fetch('https://probe.invalid/api/missing');
      assert(miss.status===404 && miss.headers.get('X-Probe-Disposals')==='1','ASP.NET 404 or disposal');
      await miss.text();
      console.log("16 routes, distinct matching scopes, one disposal each and managed 404 passed");
    }
    const page=await env.LAB.fetch("https://probe.invalid/?q=Astra");
    const html=await page.text();
    assert(page.status===200 && html.includes("<output>ARTSA</output>") && !html.includes("<script"),"server-side HTML");
    const invalid=await env.LAB.fetch('https://probe.invalid/verify?q=!');
    assert(invalid.status===400,'bad input');
    await invalid.text();
  }
};
