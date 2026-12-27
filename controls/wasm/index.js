import probe from "./probe.wasm";
const instance = new WebAssembly.Instance(probe);
export default {
  async fetch(request) {
    if (request.method !== "GET") return new Response(null, {status:405,headers:{Allow:"GET"}});
    const url = new URL(request.url);
    const input = url.searchParams.get("n") ?? "13";
    if (!/^[0-9]{1,6}$/.test(input)) return new Response("Expected n=0..999999", {status:400});
    return Response.json({
      stage: "P0", runtime: "WebAssembly control only", precompiled: probe instanceof WebAssembly.Module,
      challenge: Number(input), result: instance.exports.calc(Number(input))
    }, {headers:{"Cache-Control":"no-store"}});
  }
};
