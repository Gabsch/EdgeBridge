export function page(result) {
  // All variable fields come from the lab. Escape them even for a private test.
  const esc = value => String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const header = (label,value)=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  const report = result ? `
    <div class="state"><span aria-hidden="true">✓</span> ${result.route?"ASP.NET Core returned HTTP 200":"Mono returned a managed result"}</div>
    <p class="eyebrow">Managed result</p>
    <output>${esc(result.output)}</output>
    <p>Mono reversed your input and converted it to uppercase. The async test adds a 7 before the reversal.</p>
    <dl>
      ${header("Runtime",result.framework+" · "+result.architecture)}
      ${header("Runtime identifier",result.rid)}
      ${header("Async round trip",result.asyncOutput)}
      ${result.route?header("ASP.NET Core response",result.route.output)+header("Request scope","#"+result.route.scope+" · disposed once"):""}
      ${header("Assembly ID",result.assemblyId)}
    </dl>
    <a href="/verify?q=${encodeURIComponent(result.input)}">View JSON</a>` :
    `<div class="state fail">The Worker could not complete its checks</div>
    <p>Inspect the private Worker logs for this deployment. You can also try the <a href="/sync?q=Hello42">synchronous Mono test</a> separately.</p>`;
  return new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>EdgeBridge · Mono Lab</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#182a2d;background:#f6f7f4;font:16px/1.5 system-ui,sans-serif}
main{width:min(640px,92%);margin:clamp(24px,6vh,70px) auto}
header,form,dl div{display:flex;align-items:center;justify-content:space-between;gap:12px}
h1{font-size:clamp(30px,5vw,39px);line-height:1.2;letter-spacing:-.05em;margin:8px 0 24px;font-weight:650}
small,.eyebrow{font-size:12px;letter-spacing:.11em;text-transform:uppercase;font-weight:700;color:#38645f}
small{display:block;color:#546866}label{font-weight:550;display:block;margin-bottom:8px}
input,button{padding:12px 14px;border:1px solid #bdcbc6;background:#fff;border-radius:8px;font:inherit;color:inherit;min-width:0}
input{flex:1;font-family:ui-monospace,monospace}button{background:#154f45;color:#fff;cursor:pointer;border-color:#154f45;font-weight:600}
button:hover{background:#0b3830}section{margin-top:24px;padding:clamp(18px,4vw,32px);border:1px solid #dde4de;border-radius:16px;background:#fff}
.state{color:#176653;font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px}.fail{color:#a24533}
.state span{background:#dbf4e3;border-radius:50%;width:24px;text-align:center}
p{color:#516460;margin:10px 0 0}.eyebrow{margin:24px 0 4px}output{display:block;font:600 clamp(28px,6vw,46px) ui-monospace,monospace;letter-spacing:-.04em;overflow-wrap:anywhere}
dl{margin:22px 0}dl div{border-top:1px solid #e8ebe8;padding:11px 0}dt{color:#4b625d;font-size:15px}dd{font:14px/1.5 ui-monospace,monospace;text-align:right;margin:0;max-width:65%;overflow-wrap:anywhere}a{color:#196454;text-underline-offset:4px}
@media(max-width:500px){dl div{display:block}dd{text-align:left;max-width:none}form{gap:7px}button{padding:12px}}
</style>
<main><small>EdgeBridge</small><h1>Mono on Cloudflare Workers</h1>
<label for="q">Test an input</label><form action="/" method="get">
<input id="q" name="q" value="${esc(result?.input??"Hello42")}" maxlength="60" pattern="[A-Za-z0-9]{1,60}" title="Use 1 to 60 ASCII letters or numbers" required>
<button>Run test</button></form>
<section>${report}</section></main></html>`,{status:result?200:500,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}});
}
