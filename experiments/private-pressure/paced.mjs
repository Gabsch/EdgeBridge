// A scheduled caller variant. Serialize only the wait for each holder's early
// headers. The original wave reads all bodies, including the byte after release.
import {run as original} from './wave.mjs';

export function paced(app) {
  let gate=Promise.resolve(), failed;
  return {fetch(url,init) {
    const path=new URL(url).pathname;
    if (path!=='/ready' && !/^\/work\/(9|1[0-9]|2[0-3])$/.test(path))
      return app.fetch(url,init);
    const opening=gate.then(()=>{
      if (failed) throw failed;
      return app.fetch(url,init);
    });
    // The wave validates each response and owns its stream. Never retry a slot.
    // Once a holder reports a different instance, let the wave request release.
    gate=opening.then(res=>{ if (res.status===421) failed=Error('split'); },error=>{failed=error;});
    return opening;
  }};
}

export function run(env) { return original({APP:paced(env.APP)}); }
