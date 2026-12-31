// Fixed synthetic operations only. Never put a Request, stream or binding in a trace.
export function slot(path) {
  const match=/^\/work\/([0-9]|[12][0-9]|3[01])$/.exec(path);
  if (match) return Number(match[1]);
  const i=['/ready','/release','/stats'].indexOf(path);
  if (i<0) throw Error('operation');
  return 32+i;
}

export function operation(id) {
  return {id,context:-1,marker:0,status:0,bytes:0,end:'pending',sends:0,abort:0,wrong:0};
}

// Intercept the request-local binding only. Its Fetcher and response stay in the
// inbound handler. A swapped slot or aborted sibling invalidates the run.
export function observe(binding,row) {
  return {async fetch(request) {
    row.sends++;
    const route=({26:'headers',27:'body',28:'fault'})[row.id] ?? 'ok';
    if (new URL(request.url).pathname!=='/'+route+'/'+row.id) row.wrong++;
    let headers=false;
    request.signal.addEventListener('abort',()=>{row.abort=headers?2:1;},{once:true});
    const result=await binding.fetch(request);
    headers=true;
    return result;
  }};
}

// Read the holder's two-byte test envelope in the caller. Capture an ACK even
// if the next read rejects. All other bodies keep the native arrayBuffer path.
export async function receive(send,row,markers) {
  try {
    const reply=await send();
    row.status=reply.status;
    if (reply.body===null) row.end='eof';
    const marker=reply.headers.get('x-isolate');
    if (marker && !reply.headers.has('x-unclaimed')) {
      if (!markers.has(marker)) markers.set(marker,markers.size+1);
      row.marker=markers.get(marker);
    }
    return {
      status:reply.status,headers:reply.headers,
      body:reply.body && {async cancel(){
        row.end='cancel';
        try { await reply.body.cancel(); } catch (error) { row.end='broken'; throw error; }
      }},
      async arrayBuffer(){
        try {
          if (row.id>=9 && row.id<=23) {
            const reader=reply.body.getReader(), bytes=new Uint8Array(2);
            try {
              for (;;) {
                const {done,value}=await reader.read();
                if (done) break;
                if (row.bytes+value.length>2) {
                  await reader.cancel();
                  throw Error('oversize');
                }
                bytes.set(value,row.bytes);
                row.bytes+=value.length;
              }
            } finally { reader.releaseLock(); }
            row.end='eof';
            return bytes.buffer.slice(0,row.bytes);
          }
          const data=await reply.arrayBuffer();
          row.bytes=data.byteLength;
          row.end='eof';
          return data;
        } catch (error) { row.end='broken'; throw error; }
      }
    };
  } catch (error) {
    row.end='rejected';
    throw error;
  }
}

export function verifyTrace(trace,mode) {
  const require=(ok,label)=>{if(!ok) throw Error(label);};
  require(trace.mode===mode && ['inline','loopback'].includes(mode),'mode');
  const rows=trace.rows;
  require(rows.length===35 && new Set(rows.map(r=>r.id)).size===35,'operations');
  const contexts=new Set();
  for (const r of rows) {
    const i=r.id;
    require(Number.isInteger(i) && i>=0 && i<35,'slot');
    require(Number.isInteger(r.context) && (mode==='inline'?r.context===0:r.context>0 && r.context<=35),'owner');
    contexts.add(r.context);
    require(r.marker===1 && r.end==='eof','terminal');
    require(r.status===({24:503,26:499,27:499,28:502}[i] ?? 200),'status');
    const size=i<9?7:i<24?2:[0,8,0,0,10,262144,8,8,13,2][i-24];
    require(i===34 ? Number.isSafeInteger(r.bytes) && r.bytes>0 : r.bytes===size,'length');
    const sends=i<=8 || (i>=25 && i<=28) || i===30 || i===31;
    require(r.sends===Number(sends) && r.wrong===0 && r.abort===(i===26?1:i===27?2:0),'origin');
  }
  require(contexts.size===(mode==='inline'?1:35),'reuse');
  return trace;
}
