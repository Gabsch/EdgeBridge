// Service binding only. This never targets a live endpoint.
export default {
  async test(controller,env) {
    const ids = new Set();
    const seen = new Set();
    const checks = async n => {
      const input = 'b'+n+'Q';
      const output = '7'+[...input].reverse().join('').toUpperCase();
      const res = await env.LAB.fetch('https://probe.invalid/api/probe/'+input);
      if (res.status!==200) throw Error('HTTP '+res.status+' on '+n);
      const data = await res.json();
      if (data.input!==input || data.output!==output || data.scope!==Number(res.headers.get('X-Probe-Scope'))
          || res.headers.get('X-Probe-Disposals')!=='1' || ids.has(data.scope) || seen.has(input)) {
        throw Error('Incorrect result or lifecycle on '+n);
      }
      ids.add(data.scope);
      seen.add(input);
    };
    for(let i=0;i<8;i++){
      await Promise.all(Array.from({length:32},(_,j)=>checks(32*i+j)));
      console.log('Burst '+(i+1)+': '+ids.size+' distinct scopes verified');
    }
    if(ids.size!==256 || seen.size!==256) throw Error('Incomplete batch');
  }
};
