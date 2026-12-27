async function challenge(env, value) {
  const request = new Request("https://probe.invalid/probe", { method: "POST", body: value });
  const reply = await env.DOTNET.fetch(request);
  const text = await reply.text();
  console.log(`POST ${value} -> ${reply.status} ${text}`);
  const [framework, rid, arch, sequence, result] = text.split("|");
  const expected = [...value].reverse().join("").toUpperCase();
  if (reply.status !== 200 || !/^\.NET 10\.0\.\d+$/.test(framework)
      || rid !== "browser-wasm" || arch !== "Wasm" || result !== expected) {
    throw new Error("Unexpected managed response: " + text);
  }
  return Number(sequence);
}
export default {
  async test(controller, env) {
    const first = await challenge(env, "Hello42");
    const second = await challenge(env, "Repeat17");
    if (first !== 1 || second !== 2) throw new Error("Local worker did not reuse the probe");
    const sequences = await Promise.all(["a1b", "c2d", "e3f", "g4h"].map(x => challenge(env, x)));
    if (sequences.sort((a,b) => a - b).join() !== "3,4,5,6") throw new Error("Sequence mismatch");
    const invalid = await env.DOTNET.fetch("https://probe.invalid/probe", { method: "POST", body: "*" });
    if (invalid.status !== 400) throw new Error("Bad input accepted");
    await invalid.text();
  }
};
