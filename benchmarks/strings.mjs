// Run as a disposable workerd test with http.mjs alongside this module.
// Count visible intermediate string lengths. Never include these probes in a bundle.
import {createHttpCodec} from './http.mjs';

const original = {atob, btoa, from:Uint8Array.fromBase64, to:Uint8Array.prototype.toBase64, chars:String.fromCharCode};
const codec = createHttpCodec();

async function measure(n, method, native) {
  const json = '{"message":"' + 'a'.repeat(n - 14) + '"}';
  const base64 = original.btoa.call(globalThis,json);
  const post = method === 'POST';
  const request = new Request('https://sample.invalid/' + (post ? 'echo' : 'large/' + (n-14)), post ? {
    method, headers:{'Content-Type':'application/json','Content-Length':String(n)}, body:new TextEncoder().encode(json)
  } : {});
  const total = {method,n,native};
  let calls;
  function record(name, input, result) {
    (calls[name] ??= []).push([input.length,result.length]);
    return result;
  }
  let response;
  try {
    globalThis.atob = s => record('atob',s,original.atob.call(globalThis,s));
    globalThis.btoa = s => record('btoa',s,original.btoa.call(globalThis,s));
    String.fromCharCode = (...codes) => record('fromCharCode',codes,original.chars(...codes));
    Uint8Array.fromBase64 = native ? (s,opts) => record('fromBase64',s,original.from(s,opts)) : undefined;
    Uint8Array.prototype.toBase64 = native ? function() {return record('toBase64',this,original.to.call(this));} : undefined;
    total.read = calls = {};
    const wire = await codec.read(request);
    if (wire.body !== (post ? base64 : '')) throw Error('Input bytes changed');
    total.write = calls = {};
    response = codec.write({version:1, status:200, headers:{'Content-Length':[String(n)]}, body:post ? wire.body : base64},method);
  } finally {
    globalThis.atob = original.atob;
    globalThis.btoa = original.btoa;
    String.fromCharCode = original.chars;
    Uint8Array.fromBase64 = original.from;
    Uint8Array.prototype.toBase64 = original.to;
  }
  if (response.status !== 200 || await response.text() !== json) throw Error('Output bytes changed');
  if (native) {
    if (total.read.btoa || total.read.fromCharCode || total.write.atob || total.write.btoa ||
        total.write.fromBase64[0][1] !== n || (post && total.read.toBase64[0][0] !== n)) throw Error('Native path changed');
  } else {
    if (total.write.atob[0][1] !== n || total.write.btoa[0][1] !== base64.length ||
        (post && (total.read.btoa[0][0] !== n || total.read.fromCharCode.reduce((x,a)=>x+a[1],0) !== n))) throw Error('Fallback changed');
  }
  return total;
}

export default {async test(){
  for (const [n,method] of [[245760,'GET'],[61440,'POST']]) {
    const a=await measure(n,method,false), b=await measure(n,method,true);
    for(let i=0;i<2;++i) {
      if (JSON.stringify(await measure(n,method,false)) !== JSON.stringify(a) ||
          JSON.stringify(await measure(n,method,true)) !== JSON.stringify(b)) throw Error('Nonrepeatable calls');
    }
    console.log(JSON.stringify(a));
    console.log(JSON.stringify(b));
  }
}};
