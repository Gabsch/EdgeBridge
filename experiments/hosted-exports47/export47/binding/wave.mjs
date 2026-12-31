import {modes,kinds,fields,signature,plan} from './plan.mjs';
function exact(chunks,identity){
 let i=0;
 for(const chunk of chunks)for(let j=0;j<chunk.length;j++,i++){
   const expected=identity?signature.charCodeAt(i):((11+31*i+17*(i>>>8)+71*(i>>>16))&255);
   if(chunk[j]!==expected)return 0;
 }
 return Number(!identity||i===signature.length);
}
export async function collect(target,phase){
 const markers=new Map(),rows=[];
 for(const s of plan(phase)){
   const out={phase,index:s.index,mode:modes.indexOf(s.mode),kind:kinds.indexOf(s.kind),
     complete:0,bytes:0,chunks:0,trace:0};
   const chunks=[];
   const start=Date.now();
   let response;
   try{
    response=await target.fetch('https://app.invalid/'+s.mode+'/'+s.kind+'/'+s.id);
    out.headersMs=Date.now()-start;
    out.status=response.status;
    if(response.body){
      const reader=response.body.getReader();
      try{
        for(;;){
          const {done,value}=await reader.read();
          if(done)break;
          out.firstMs??=Date.now()-start;
          out.bytes+=value.byteLength;out.chunks++;
          if(out.bytes>262144||out.chunks>4096){await reader.cancel();throw Error('capture cap');}
          chunks.push(value);
        }
      }finally{reader.releaseLock();}
    }
    out.complete=1;
   }catch{/* Preserve the received status and prefix. Leave absent fields missing. */}
   out.totalMs=Date.now()-start;
   out.valid=exact(chunks,s.kind==='id');
   if(response){
    const headers=response.headers;
    const length=headers.get('content-length');
    out.length=length===null?-1:/^[0-9]{1,7}$/.test(length)?Number(length):-2;
    out.contentType=[null,'text/plain; charset=utf-8','application/octet-stream'].indexOf(headers.get('content-type'));
    out.cache=[null,'private, no-store'].indexOf(headers.get('cache-control'));
    out.leak=Number(['content-range','x-hint','x-local-object','x-object','x-local-delta','content-encoding'].some(k=>headers.has(k)));
    try{
      const t=JSON.parse(headers.get('x-lab'));
      if(t.id===s.id&&typeof t.marker==='string'&&t.marker.length===36){
        if(!markers.has(t.marker))markers.set(t.marker,markers.size+1);
        out.instance=markers.get(t.marker);
        out.trace=Number(t.mono===1&&t.retired===0&&t.timeouts===0&&t.transport==='base64-v1'&&
          Array.isArray(t.pending)&&t.pending.length===5&&t.pending.every(x=>x===0));
        for(const k of ['starts','finishes','pumps','calls','managed','delta','pulls','reads'])out[k]=t[k];
      }
    }catch{/* A missing diagnostic cannot earn a positive result. */}
   }
   rows.push(fields.map(k=>Number.isSafeInteger(out[k])&&out[k]>=-2&&out[k]<100000000?out[k]:-1));
 }
 return {phase,rows};
}
