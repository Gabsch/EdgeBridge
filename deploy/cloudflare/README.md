# Direct Cloudflare reproduction

These commands run locally. They check the integrated Worker, preserve the seven module bytes and optionally ask Wrangler to package them in dry-run mode. They require no Cloudflare credentials. A successful dry run establishes packaging only. Count an independent direct deployment separately from the private ChatGPT Sites observation.

## Rehearse locally

Use Node 24.24.0 and workerd 1.20261217.1 as in the repository quick start. Set `WORKERD` to an absolute executable path or put `workerd` on PATH. From the repository root, retain the integrated build produced by `bash runtime/run.sh` with `MONO_ONLY` unset. Then run the following.

```bash
node --test deploy/cloudflare/verify.test.mjs
node deploy/cloudflare/preflight.mjs
node deploy/cloudflare/verify.mjs deploy/cloudflare/dist/pair.json
```

You can supply the path to another integrated build as the first argument of `preflight.mjs`. It must contain both `manifest.json` and `dist/server/`. The script rejects a Mono-only build, extra files and mismatched module hashes. Each successful run refreshes these ignored files in `deploy/cloudflare/dist/`.

| Path | Contents |
| --- | --- |
| `server/` | Exactly six ES modules and one precompiled `mono.wasm` |
| `local.json` | Input manifest hash, module hashes, compatibility settings, assembly ID and local replay |
| `pair.json` | Two local HTTP status/body captures as an example of the verifier input |

The local assembly ID (MVID) is read from the same staged modules through a fresh workerd service binding. Each rebuild can have its own ID. Keep the matching local reference until any later comparison is complete. A matching MVID helps correlate a build with a response. It cannot authenticate the deployment or prove where copied JSON originated.

## Optional Wrangler dry run

The install step requires access to the npm registry. Skip it if `WRANGLER` already points to an absolute Wrangler 4.177.0 executable.

```bash
npm install --prefix deploy/cloudflare/.scratch --no-save --package-lock=false --ignore-scripts --no-audit --no-fund wrangler@4.177.0
node deploy/cloudflare/preflight.mjs --wrangler
```

The script uses a separate CLI home and runs only the version check and `deploy --dry-run` with telemetry disabled. The checked-in configuration disables workers.dev and version URLs and declares no routes. It uses compatibility date 2026-01-01 without flags. Wrangler discovers the modules in `dist/server/` without rebundling. Look for six additional modules beside the entry point, including `mono.wasm` as `compiled-wasm`. The script compares the seven hashes again in Wrangler's output directory, ignoring its generated README. Check the printed gzip figure against the intended account's current limits. A local size estimate cannot confirm provider acceptance, CPU, peak memory or startup time.

## Collect direct evidence on an authorized account

1. Have the account owner provision a **fresh, private** Worker name for this test through their normal release process. Existing names can already have routes or bindings. Retain the checked-in compatibility date, flags, module rules and both disabled URL settings. Confirm access control before sending probes. This repository does not run a live deployment.
2. Use an existing access-controlled test caller with a service binding named `LAB` to that Worker. The two requests below address the binding. The dummy hostname is never a public destination. Run this snippet inside the caller's authenticated handler with its own `env`. Do not add a public forwarding route.
3. Save just the resulting JSON array to an ignored local file, e.g. `deploy/cloudflare/.evidence/direct.json`. Exclude the caller URL, account IDs, response headers, cookies, tokens, logs and request identifiers. Capture each actual HTTP status independently of the embedded route status. If the caller returns an error or login page, record that failure separately.
4. Run `node deploy/cloudflare/verify.mjs deploy/cloudflare/.evidence/direct.json` against the staged local reference. Preserve its allowlisted output, the UTC observation time, provider, tool versions, compatibility settings and module hashes. Label any manual transcription. Keep partial failures and local examples separate from direct hosted evidence.

```js
const captures = [];
for (const q of ["Edge37", "Worker92"]) {
  const reply = await env.LAB.fetch("https://probe.invalid/verify?q=" + q);
  if (reply.status !== 200 || !reply.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Probe failed for " + q + " with HTTP " + reply.status);
  }
  captures.push({ status: reply.status, body: await reply.json() });
}
return Response.json(captures, { headers: { "Cache-Control": "no-store" } });
```

| Challenge | Synchronous | Asynchronous and ASP.NET |
| --- | --- | --- |
| `Edge37` | `73EGDE` | `773EGDE` |
| `Worker92` | `29REKROW` | `729REKROW` |

Both captures must show .NET 10.0.16, browser-wasm, Wasm, the expected local assembly ID, HTTP and route status 200, positive integer sequence and scope, and one disposal. Local replay requires different scopes and sequences. Hosted requests may hit different isolates whose counters start at one, so equality across two remote responses cannot establish scope reuse. Check scope isolation separately with the local burst suite.

See the Cloudflare documentation for [unbundled modules](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Fwrangler%2Fconfiguration%2F), [workers.dev](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Fconfiguration%2Frouting%2Fworkers-dev%2F), [version URLs](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Fversions-and-deployments%2Fversion-urls%2F), [HTTP service bindings](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Fruntime-apis%2Fbindings%2Fservice-bindings%2Fhttp%2F) and [Worker limits](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Fplatform%2Flimits%2F).
