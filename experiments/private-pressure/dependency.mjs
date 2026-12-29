// Only the fixed synthetic URLs from the consumer have meaning here.
export default {
  async fetch(request) {
    const path = new URL(request.url).pathname.slice(1);
    if (!/^(?:ok\/(?:[0-8]|25|30|31)|headers\/26|body\/27|fault\/28)$/.test(path))
      return new Response(null,{status:404});
    const headers = {'x-probe':path,'cache-control':'no-store'};
    if (path === 'fault/28') return new Response('unavailable',{status:503,headers});
    if (path === 'headers/26') {
      await scheduler.wait(1800, {signal:request.signal});
      return new Response('late',{headers});
    }
    if (path === 'body/27') {
      let timer;
      const body = new ReadableStream({
        start(control) {
          control.enqueue(new Uint8Array([80]));
          timer = setTimeout(()=>control.close(),1800);
        },
        cancel() { clearTimeout(timer); }
      });
      return new Response(body,{headers});
    }
    return new Response('bound-' + path.split('/')[1],{headers});
  }
};
