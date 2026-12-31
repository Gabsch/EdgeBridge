# Private pressure baseline

This is a disposable single-wave SDK consumer for [#28](https://github.com/Gabsch/EdgeBridge/issues/28). It exercises ASP.NET Core, the default Base64 transport and HttpClient over an actual Worker service binding. Nothing in the package or its admission policy changes. The test deliberately fills buffers and holds requests. Use only a fresh, isolated, synthetic deployment.

## Replay locally

Follow the repository [development prerequisites](../../README.md#run-all-development-checks) on Linux x64. Start from a clean checkout. Use a fresh output directory outside the checkout.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
out="$(mktemp -d)/stage"
bash experiments/private-pressure/run.sh "$out"
node --test experiments/private-pressure/check.test.mjs
node evidence/check.mjs
```

The runner packs the SDK, restores the generated consumer against a disposable local feed and verifies all 15 published modules against the SDK manifest. It stages a private dependency, the SDK app with a test-only outer module, and a scheduled caller. The two workerd processes load the same files, with nodejs_compat added only to the second app. The local caller has an extra loopback entry that calls the same run function. External fetch is blocked. The runner needs no cloud credentials and never deploys. Its build.json and local.json belong to the new run. Compare the assembly and module hashes within a run. Rebuilding in a new path can change them.

## Protocol

| Slots | Work | Evidence required |
| --- | --- | --- |
| 0, 1 to 8 | First request and eight sequential repeats | Exact binding response for each request |
| 9 to 23 | Hold a touched 256 KiB body and 768 KiB scratch per handler | All 15 active together, 15 MiB live, zero prior denials, intact scratch and the right reply byte after release |
| 24 | Write a prefix and sensitive test header, then request oversized scratch under pressure | One rejected reservation, empty 503 and no test header |
| 25 | Delay 20 ms, then use the dependency | Correct sibling body during pressure |
| 26, 27 | Call HttpContext.Abort after 80 ms with headers pending or the second body read pending | Managed cancellation, binding signal in the right phase, empty 499s and no test header. The body case must read the first byte first |
| 28 | Dependency returns 503 | Application maps the expected upstream header and body to 502 |
| 29 to 31 | Full-size recovery and two more sends | All 262,144 bytes verified and both binding responses correct |

Three unnumbered observer requests put a barrier before pressure, release the holders, then read the counters. Each pressure slot records whether all holders were active on entry. The final masks require the 32 numbered requests to start, complete and dispose once each. The app reads managed counters before allocating the stats body. The outer module reads scheduler counters after that dispatch finishes. These are two distinct observation points. A module nonce and a caller wave nonce detect split placement. The first request claims the app instance for this run. A different instance or an occupied one makes the wave inconclusive. An absent marker, wrong status, partial reply or failed counter check cannot pass.

Only the 15 holders return early **test envelope** headers to the caller. Their two-byte bodies consist of an acknowledgement and one validated managed reply byte. This keeps the barrier independent of how many pending header waits the host permits. The caller drains every holder. Denied, cancelled and recovery replies use the actual SDK status and bytes. The envelope establishes neither general response streaming nor public ingress behavior. The two aborts are initiated by the application. They do not model a lost client socket or prove that remote work stops immediately.

## Distinguish placement from the managed workload

After the original local replay, use its exact output and the same pinned workerd. All three commands below use the original managed assembly and dependency. The two derived stages each need a fresh directory. Nothing here contacts a provider.

```bash
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
kit=experiments/private-pressure
node "$kit/local.mjs" "$out" --split
for mode in single paced; do
  node "$kit/variant.mjs" "$mode" "$out" "$out-$mode"
  node "$kit/local.mjs" "$out-$mode"
done
node --test "$kit"/*.test.mjs
```

| Case | What changes | Meaning |
| --- | --- | --- |
| Original | The caller starts 15 independent holder requests together. | Only a verified single-isolate result measures the intended overlap. |
| Local split | A local binding routes slots 11 and 15 to the original app, the other holders and the barrier to a second copy, and varies only where release lands. | An extra observer queries the first copy after the wave. This tests one possible cause of expiry. Never deploy this local router. |
| Single | One outer request enters the app. A test module drives the original wave through 35 local calls sharing its execution context. The app still calls the separate dependency. | Checks the managed workload and binding under pressure. Independent inbound invocations and placement are outside this control. |
| Paced | A caller adapter waits for each holder's early response headers before opening the next. It leaves the bodies pending and waits for the same barrier. The app and dependency are byte-identical to the original. | Still independent calls. All 15 reservations must overlap before the five pressure calls. A 421 stops new admissions. Numbered slots never retry. Cleanup can send another unnumbered release if the first one failed. A split remains inconclusive. |

The derived manifests retain the source revision of the base consumer. Compare the full module maps and entrypoints to identify each variant. Never use the base revision alone to identify an adapter. Use a fresh deployment for each run. Both the single control and the original have a file named `wave.mjs` in the caller, with different meanings. The single control places the original wave in the app.

## Measure nested entries separately

Use the original rehearsed stage in both modes. Keep these stages separate from the direct, single and paced runs.

```bash
for mode in inline loopback; do
  node "$kit/variant.mjs" "$mode" "$out" "$out-$mode"
  node "$kit/local.mjs" "$out-$mode"
done
node --test experiments/private-pressure/*.test.mjs
```

The same single-call adapter enters the app once. The inline arm shares the outer JavaScript context across all 35 dispatches. The loopback arm invokes a named [ctx.exports entrypoint](https://developers.cloudflare.com/workers/runtime-apis/context/#exports) for each. The two arms have identical modules apart from the generated mode argument. Both use the original pressure wave, HTTP adapter, managed payload and separate service binding. The fixture leaves the SDK untouched.

Each trace row records the fixed operation (0 through 31 for work, 32 for ready, 33 for release, 34 for stats), context ordinal (0 for outer, -1 if unseen), app marker ordinal (0 if missing or rejected before reaching the fixture), HTTP status, bytes consumed, terminal state, sends on its binding, abort phase (1 before response headers, 2 after) and wrong-route count. A weak map compares context object identity. The trace holds only synthetic observations. For holders the driver records each read, including a one-byte ACK followed by a broken body. For other responses it records the size once the body finishes. A rejected call may lack its context, marker or response. An unclaimed 421 carries a diagnostic nonce. Exclude it from app instance counts. A split can require a second release attempt. Keep the failed trace and require the complete original checks plus 35 distinct completed operations for a pass.

The outbound observer checks which per-request adapter received the expected route and signal. The two cancellations are initiated in ASP.NET Core. This says nothing about an external client disconnect. A nested call can share the outer request's resource limits. A provider limit, a missing terminal observation or independent calls landing on different instances cannot establish same-instance pressure. Preserve original failures for comparison.

## Controlled private run

1. Rehearse locally first. Use the resulting files without repacking. Create three fresh, private services in dependency, app, caller order with workers.dev, previews and routes disabled. Never attach these fixtures to an existing app. The wrangler.json files specify the graph and settings. For multipart script upload use the basenames inside each server directory as module names, the basename of main as main_module, and the Wasm and ES module MIME types.
2. Use exactly the declared service bindings, with one additional plain text EXPIRES_MS binding for the scheduled caller. Set it to a short future UTC timestamp in milliseconds. There is no fetch handler on the deployed caller. Check disabled exposure, dates, flags, bindings and every downloaded module digest before enabling a trigger.
3. Attach private tails to the new services. Add one temporary UTC cron entry with a single eligible minute before expiry. The caller disables retries. Wait for the PRESSURE28 line. A missed trigger is no result. Never reuse an app after a wave. Separate split placement from a failed assertion. Keep only the test fields and allowlisted event summaries.
4. Remove the schedule and tails, delete the caller, app and dependency in reverse order, confirm absence, and log out. Do the same on failure.

See the [record and limits](../../evidence/private-pressure/README.md). Local controls and hosted observations are distinct. Neither gate certifies a 64-owner limit, managed heap retention, scheduling fairness over time or a safe production capacity.
