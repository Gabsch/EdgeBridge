# Direct Cloudflare reproduction

The [29 December 2026 hosted run](../../evidence/qualification/README.md) used these local inputs with a temporary scheduled caller and private service bindings. It records both the setup failures and the verified responses.

These commands run locally. They check the integrated Worker, preserve the seven module bytes and optionally ask Wrangler to package them in dry-run mode. They require no Cloudflare credentials. A successful dry run establishes packaging only. Count an independent direct deployment separately from the private ChatGPT Sites observation.

## Stage a private rehearsal

Use the [repository toolchain](../../README.md#run-all-development-checks) and a clean checkout. For the original [#1 reproduction](https://github.com/Gabsch/EdgeBridge/issues/1) run the following at the repository root. The output directory must be new.

```bash
work="$(mktemp -d)"
bash deploy/cloudflare/rehearse.sh "$work/first"
```

To also publish the SDK sample to an isolated local feed, compare its shared application assembly with Kestrel and test a separate inventory Worker, add `--orders`.

```bash
bash deploy/cloudflare/rehearse.sh "$work/both" --orders
```

Either command runs the original integrated build, checks both workerd modes, executes the verifier tests and replays the two challenges over a local service binding. When `WRANGLER` names the pinned executable it also runs the original seven-module dry run and packages every staged service locally. The final workerd run uses the staged module bytes, compatibility settings, service names, binding names and [caller helpers](capture.mjs). No command here contacts a Cloudflare account. Neither command grants access to the staged Workers.

| Output in each run | Use |
| --- | --- |
| `reference/dist/` | Preserve the seven modules, hashes, local MVID and initial challenge pair for later comparison. |
| `private/lab/` | Original integrated probe with exactly seven modules, compatibility date 2026-01-01 and no flags. |
| `private/orders/` | Optional SDK Orders consumer with its own manifest-verified modules, `new_module_registry`, `enable_request_signal` and an `ORIGIN` service binding. |
| `private/inventory/` | Optional fixed test fixture for `ORIGIN`. It accepts only the stock keys for two fictional products. |
| `private/capture.mjs` | Two fixed checks to import into an existing authenticated test handler. It exposes no HTTP entry point. |
| `private/local-evidence.json` | Allowlisted local challenge outputs, manifest hashes, optional order status list and optional Wrangler sizes and module hashes. |
| `consumer/` | Optional original SDK bundle with its manifest and notices. Retain the notices outside the deployed modules. |

Each staged service gets a separate `wrangler.json` with a random name suffix, no public route, workers.dev and preview URLs disabled and rebundling disabled. The generated workerd configuration exercises binding topology locally. Only an authorized provider deployment can confirm the actual Wrangler upload, access policy, startup, CPU and account limits.

### Local observation on 29 December 2026

[Recorded evidence](local-evidence.json) comes from an isolated archive of [the #64 merge](https://github.com/Gabsch/EdgeBridge/commit/e8a3d2c110a5cd6d0ae64bc464fa984a4126b6f8), Git tree `f6f932c7dc78d070e3e8a183d07881c3ae52e7ee`, with the rehearsal tooling added here. Linux x64, SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12. A separate clean export of the same tree passed `bash test.sh` with both the integrated application and the Mono-only control. Only the integrated application supplies the original challenge pair.

The lab reported 8,109,663 raw bytes and 3,113,017 summed gzip bytes. The SDK Orders build reported 8,641,089 and 3,317,013 respectively. These are local module totals. The SDK run uses the baseline Base64 transport.

Wrangler 4.177.0 packaged the same builds in dry-run mode. All 21 module copies matched their input hashes. Wrangler identified both Mono modules as compiled WebAssembly and reported the private ORIGIN binding only for Orders.

| Staged Worker | Matching modules | Uncompressed upload (KiB) | Gzip (KiB) |
| --- | ---: | ---: | ---: |
| Original lab | 7 | 7,919.59 | 3,040.73 |
| SDK Orders | 13 | 8,438.56 | 3,237.21 |
| Inventory fixture | 1 | 0.41 | 0.27 |

Cloudflare's [Worker size limit](https://developers.cloudflare.com/workers/platform/limits/#worker-size) on the observation date was 64 MiB uncompressed on Free and Paid. Gzip is informational. These local dry runs do not establish upload acceptance, CPU, peak memory or startup time.

Both original challenges returned HTTP and ASP.NET Core status 200, with distinct scopes disposed once. The SDK consumer passed the bound and unbound smoke checks in both compatibility modes. In the staged topology an empty POST to a GET returned 405, then the order checks saw 201, 409, 502 and 201 for success, insufficient stock, a synthetic outage and recovery. The caller checked the receipt type, product, quantity, ID and Location and discarded all receipt identifiers. The SDK sample has no `/verify` route. Record it independently from the original pair.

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
export WRANGLER="$PWD/deploy/cloudflare/.scratch/node_modules/.bin/wrangler"
work="$(mktemp -d)"
bash deploy/cloudflare/rehearse.sh "$work/packaged" --orders
```

For an existing integrated build, `node deploy/cloudflare/preflight.mjs --wrangler` checks the original lab alone. The [staged packaging check](wrangler.mjs) uses a temporary CLI home and passes only PATH, HOME, CI and a disabled telemetry setting to Wrangler. It runs only the version check and `deploy --dry-run`. It validates the complete module file set and each SHA-256 digest, allowing Wrangler's generated README. It also checks the compiled Mono module type, expected service binding and dry-run confirmation. The evidence omits the generated service names and CLI logs.

## Collect direct evidence on an authorized account

1. Have the account owner check the staged service names for collisions and provision **fresh private Workers** through their normal release process. Existing names can already have routes or bindings. Retain the staged compatibility settings and module rules. Confirm that each service is reachable only through the intended private bindings before sending probes. Upload the lab separately. For the optional check, provision inventory before Orders.
2. In an existing access-controlled test caller, bind `LAB` to the lab and optionally `ORDERS` to the Orders Worker. Import `capturePair` and optionally `checkOrders` from the generated `private/capture.mjs`. Set `expectedId` to the assembly ID from the same run's local pair. Inside the authenticated handler use the following snippet. The dummy destinations are service-binding request URLs. Do not expose a forwarding route.

```js
const captures = await capturePair(env, expectedId);
return Response.json(captures, { headers: { "Cache-Control": "no-store" } });
```

3. Save just this array in a private local file. Run `node "$work/first/reference/verify.mjs" /path/to/direct.json` against the matching staged reference, substituting the correct run directory. For the individual commands above use `node deploy/cloudflare/verify.mjs /path/to/direct.json`. Exclude caller URLs, account IDs, response headers, cookies, tokens, logs and request identifiers. If the caller returns an error or login page, record that failure separately.
4. For the optional independent SDK check, call `await checkOrders(env)` in a separate authenticated action and retain only the returned five statuses. A successful lab challenge does not qualify Orders or its binding.
5. Preserve the allowlisted results, UTC observation time, provider, tool versions, compatibility settings and module hashes. Label any manual transcription. Keep partial failures and local examples separate from direct hosted evidence. Remove the temporary services and caller bindings after the exercise.

| Challenge | Synchronous | Asynchronous and ASP.NET |
| --- | --- | --- |
| `Edge37` | `73EGDE` | `773EGDE` |
| `Worker92` | `29REKROW` | `729REKROW` |

Both captures must show .NET 10.0.16, browser-wasm, Wasm, the expected local assembly ID, HTTP and route status 200, positive integer sequence and scope, and one disposal. Local replay requires different scopes and sequences. Hosted requests may hit different isolates whose counters start at one, so equality across two remote responses cannot establish scope reuse. Check scope isolation separately with the local burst suite.

See Cloudflare's documentation for [unbundled modules](https://developers.cloudflare.com/workers/wrangler/configuration/), [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/), [version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/), [HTTP service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) and [Worker limits](https://developers.cloudflare.com/workers/platform/limits/).
