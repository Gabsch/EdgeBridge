async function challenge(env, value, expected = 200) {
  const request = new Request("https://probe.invalid/probe/" + value);
  const reply = await env.DOTNET.fetch(request);
  const text = await reply.text();
  const scope = reply.headers.get("X-Probe");
  console.log(`GET ${value} -> ${reply.status} ${text} scope=${scope}`);
  const [framework, rid, arch, sequence, result] = text.split("|");
  const transformed = [...value].reverse().join("").toUpperCase();
  if (reply.headers.get("X-Disposals") !== "1" || reply.status !== expected || (expected === 200 && (!/^\.NET 10\.0\.\d+$/.test(framework)
      || rid !== "browser-wasm" || arch !== "Wasm" || result !== transformed || sequence !== scope))) {
    throw new Error("Unexpected managed response: " + text);
  }
  return Number(scope);
}
export default {
  async test(controller, env) {
    const first = await challenge(env, "Hello42");
    const second = await challenge(env, "Repeat17");
    if (first !== 1 || second !== 2) throw new Error("Unexpected worker lifetime");
    const sequences = await Promise.all(["a1b", "c2d", "e3f", "g4h"].map(x => challenge(env, x)));
    if (sequences.sort((a,b) => a - b).join() !== "3,4,5,6") throw new Error("Sequence mismatch");
    await challenge(env,"missing/path",404);
    const post = async value => env.DOTNET.fetch("https://probe.invalid/probe", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Value: value })
    });
    const reply = await post("Probe42");
    const json = await reply.json();
    console.log("POST JSON", reply.status, json, "disposals", reply.headers.get("X-Disposals"));
    if (reply.status !== 200 || !reply.headers.get("Content-Type")?.includes("application/json") || json.Result !== "24EBORP" || json.Scope !== 8 || reply.headers.get("X-Probe") !== "8" || reply.headers.get("X-Disposals") !== "1") throw new Error("JSON response mismatch");
    const invalid = await post("**");
    await invalid.text();
    console.log("POST invalid value", invalid.status, "disposals", invalid.headers.get("X-Disposals"));
    if (invalid.status !== 400 || invalid.headers.get("X-Disposals") !== "1") throw new Error("Bad input accepted or scope leak");
  }
};
