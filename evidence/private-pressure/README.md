# Combined pressure and cancellation

29 December 2026. [#28](https://github.com/Gabsch/EdgeBridge/issues/28) tracks qualification of the [response reservation policy](../../docs/decisions/0010-response-admission.md). The measured path uses a fresh SDK consumer, the default scheduler, Base64 v1, no application cache and a separate synthetic dependency. There is no request short circuit or custom serialization path.

The [fixture and procedure](../../experiments/private-pressure/README.md) at [6585117](https://github.com/Gabsch/EdgeBridge/commit/6585117c4ab5516b6b002b3a555c689177bee318) build on main at b334ea6. [build.json](build.json) records the source revision, managed consumer digest, dates, flags and all 20 module digests. The caller binds APP to the app. The app binds HTTP_ORIGIN to the dependency. The assembly ID is `14732d13-fd0c-46d5-aa3a-82054d3c554f`. The two [local processes](local.json) loaded those same bytes. Tools were Linux x64, SDK 10.0.405, .NET and ASP.NET Core 10.0.16, local SDK packages 0.4.0-alpha.2, Node 24.24.0 and workerd 2026-12-17.

## Local workerd

Both controls passed. Each wave used one fresh app isolate. The 15 handlers held 15,728,640 bytes together. All five pressure handlers entered with all 15 still active. The dispatcher peaked at 20 owners. Exactly one larger reservation was rejected with an empty 503. The delayed sibling returned 200. Both application aborts produced empty 499s. The upstream 503 became 502. All 15 holder replies were intact. A 256 KiB response and two further bound responses succeeded.

| Caller elapsed ms | First | Repeat median | Repeat p95 | Hold range | Denial | Sibling | Before headers | Body read | Fault | Full recovery | Wave |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain | 511 | 23.5 | 28 | 167 to 170 | 11 | 44 | 103 | 108 | 25 | 23 | 946 |
| With nodejs_compat | 496 | 30 | 170 | 178 to 179 | 12 | 47 | 97 | 111 | 27 | 27 | 1,155 |

Elapsed time covers the call through consuming and checking the body. The eight repeats follow the first sequentially. Median averages the middle pair. Nearest-rank p95 is the maximum of eight, including the 170 ms outlier. Hold durations include the deliberate barrier. Timer checks establish progress and phase, without an accuracy threshold. The first call includes initialization but cannot identify its individual costs. Worker Date.now() measurements have host clock limitations. This is a functional baseline with small samples. It cannot rank modes.

| Accounted bytes | Peak in each local wave | Live at final managed observation |
| --- | ---: | ---: |
| Body | 3,932,928 | 0 |
| Scratch | 11,796,480 | 0 |
| Snapshot | 262,144 | 0 |
| Transfer | 1,660,256 | 0 |
| Combined | 15,729,492 | 0 |

Category peaks occur at different times. The 16 MiB ceiling includes a 1 MiB small allocation reserve. There were 35 dispatcher starts and finishes, 15 sends, 2 cancellations, zero timeouts, zero retired owners and zero abandoned bytes. The 32 tracked requests each completed and disposed once. Signal observations concern the request passed into the binding. Downstream cancellation, process RSS, managed heap retention, per-isolate memory and a safe production capacity remain unmeasured.

## Private Workers with independent inbound calls

The [29 December 21:11 UTC capture](direct.json) used all 20 original modules. The caller saw **794 ms** for the first successful bound request. Its eight successful repeats took 19, 18, 17, 14, 16, 14, 17 and 19 ms (median 17 ms, nearest-rank p95 19 ms). The app event for the first request reported 675 ms CPU and 698 ms wall time. The eight following app events reported 2 to 6 ms CPU and 12 to 17 ms wall time. These are individual samples. The initial call includes startup and the binding round trip.

**Inconclusive at the holder barrier.** The caller observed two app instances. Slots 9 and 12 returned 421. Slots 11 and 15 reported exceptions after 7,033 and 7,029 ms. The caller entered no pressure slots and received no final managed counters. The captured 13 app events and nine dependency events are partial. There is no evidence for the destination of the release request. The caller's zero verified holders is a count of validated replies, not a count of allocated buffers. No hosted memory or capacity estimate follows.

### Vary only the release destination locally

The [forced split](split.json) uses the original app twice in a local workerd process. Slots 0 through 8, 11 and 15 go to the claimed instance. The other holders and the barrier reach the second instance. Both configurations produced these outcomes.

| Release destination | Release status | Intact holders | Expired holders | Live charged bytes after settling |
| --- | ---: | ---: | ---: | ---: |
| Claimed instance | 200 | 2 | 0 | 0 |
| Other instance | 421 | 0 | 2 | 0 |

All eleven admitted slots completed and disposed once in both cases. Both outcomes remain inconclusive for the full workload. A misdirected release is sufficient to cause two expiries here. The control cannot establish that this happened remotely.

### Separate the two follow-ups

The [single manifest](single-build.json) moves the original wave and verifier into the app. The 16 original app modules are unchanged. Both [local single-invocation controls](single-local.json) passed. The [paced manifest](paced-build.json) changes only the caller and preserves independent inbound calls. Both [local paced controls](paced-local.json) passed. All four local runs used the original managed assembly ID, reached the 15 MiB barrier, verified all 32 tracked lifetimes and drained all 35 dispatches.

### One real inbound invocation on private Workers

The [21:56 UTC control](single.json) passed. The observer saw 35 starts and finishes, 20 simultaneous owners, both cancellation phases and no pending dispatches, exchanges, retired owners or timeouts. All 15 holders returned intact bytes. One large reservation was denied with an empty 503. The sibling returned 200, two aborts returned empty 499s, the upstream error became 502 and all three recovery slots succeeded. Each of the 32 managed slots completed and disposed once. The combined high water mark was 15,729,492 charged bytes. No live or abandoned reservations remained.

The app event reported **883 ms CPU and 1,053 ms wall time**. The caller event reported 1,145 ms wall time. The internal JavaScript clock reported 282 ms for the wave, 47 ms for the first dispatch and 13 to 16 ms for the eight repeats. Those internal measurements exclude time captured by the provider. Use the provider event for the whole invocation. Comparing 47 ms to the original caller's 794 ms would confound different measurement points.

The app observed 15 outbound sends, including an abort before headers and one during a body read. The separate dependency stream captured only 11 events. It lacks slots 26, 27, 30 and 31. The result verifies the binding signals and caller-visible recovery. It cannot establish when downstream work stopped. The same execution context served all inbound dispatches. This result cannot qualify independent Worker invocations.

### Independent calls with paced admission

The [22:17 UTC capture](paced.json) used a fresh deployment with the original 16 app modules and dependency. Only the scheduled caller changed. In both local modes the paced control passed with 15 simultaneous holders. A holder’s elapsed time includes waiting for earlier headers in the caller.

**Inconclusive before the barrier.** All nine initial calls succeeded. The caller measured 2,036 ms first, then 36, 29, 28, 28, 31, 26, 27 and 27 ms (median 28 ms, nearest-rank p95 36 ms). The first app event reported 1,731 ms CPU and 1,813 ms wall time. The eight repeats reported 9 to 16 ms CPU and 22 to 31 ms wall time. Different instances and small samples preclude a performance comparison.

The second holder (slot 10) and the cleanup request to `/release` both returned 421. The capture contains no final event for slot 9. There were 11 app events, nine dependency events and a caller event with 9,365 ms wall time. No pressure slot ran. The release missed the claimed instance in this trial. This confirms that the local failure scenario can occur on the service graph. It does not show whether slot 9 expired, nor where the earlier burst's release landed.

### Decision

Leave #28 open. A second split with paced admission warrants a placement experiment before more ordinary burst retries. Require independently observed invocation lifetimes, a single app instance, the original managed build and all pressure assertions. Distinguish any explicit affinity mechanism from the ordinary service-binding route. Preserve the single-invocation pass as a separate functional result.

All three private reports matched a second caller observer. Captured event versions matched the respective deployment digests. The evidence omits account identifiers, Worker names, private URLs and raw logs. Each schedule was removed and the temporary Workers were verified absent.

## Offline verification

Run `node evidence/check.mjs` and `node --test experiments/private-pressure/*.test.mjs`. They compare the recorded inputs and observations, including the managed masks, binding phases, per-slot timing consistency and cleanup. Negative cases cover a split, missing markers, partial headers and leaked bytes including a UTF-8 BOM. A split cannot hide a separately observed corrupt response. The checks cannot authenticate the original host.

## Local context comparison, 30 December 2026

[Reproduce the two arms](../../experiments/private-pressure/README.md#measure-nested-entries-separately) from the same base. These four isolated local trials reuse the managed assembly of the earlier private runs. Each starts in a fresh workerd process. One outer entry initiates the wave in both arms. Only the loopback arm calls a named Worker entrypoint.

| workerd | Arm | Distinct JS contexts | Outer uses | Peak owners | Intact holders | Binding sends | Peak charged bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| plain | [inline](inline-local.json) | 1 | 35 | 20 | 15 | 15 | 15,729,492 |
| plain | [loopback](loopback-local.json) | 35 | 0 | 20 | 15 | 15 | 15,729,492 |
| nodejs_compat | inline | 1 | 35 | 20 | 15 | 15 | 15,729,492 |
| nodejs_compat | loopback | 35 | 0 | 20 | 15 | 15 | 15,729,492 |

All four had one app marker and 35 complete responses. The release response was 200 with the expected two bytes. Each binding route matched the originating adapter. The two aborts occurred on slots 26 and 27 in the expected phases. A denied reservation returned an empty 503. All 32 work scopes disposed once, all dispatches finished, and live and abandoned reservations returned to zero. The first call and eight repeats are stored per run. These small local samples support no comparative latency or billing claim.

The observation distinguishes JavaScript contexts inside one outer request. Ordinary service binding placement remains unresolved. The [binding limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#limits) and the host's scheduling policy require separate hosted evidence. The separate hosted run follows below.

## Hosted loopback, 31 December 2026

**Passed for one outer invocation with 35 distinct inner JavaScript contexts.** The [scheduled caller report](loopback.json) and a second observer agreed. A fresh private deployment used the [loopback modules](loopback-build.json) from [283af5c](https://github.com/Gabsch/EdgeBridge/commit/283af5cf511a86b0ac8c83a0c6d55b0bf637f70c). The original 15 SDK modules, managed assembly, pressure protocol, app front and outbound dependency were unchanged. Both local workerd modes passed again before upload. The app ran with the base flags on Cloudflare. The caller entered the app once through its service binding. Each inner operation entered through the named Probe binding in [ctx.exports](https://developers.cloudflare.com/workers/runtime-apis/context/#exports).

* One app marker, 35 distinct context ordinals, no outer context reuse, 35 complete responses and 20 peak owners. All 15 holders were active together at 15,728,640 live bytes. Each completed with its own expected byte after release.
* During that overlap the oversized write returned an empty 503, the sibling returned 200, and the two application aborts returned empty 499s. The binding signals arrived before headers on slot 26 and during the pending body read on slot 27. The upstream 503 became the expected 502. No partial header or body escaped.
* Release returned 200 and two bytes. Recovery returned all 262,144 expected bytes, followed by two successful binding calls. All 32 numbered scopes started, completed and disposed once. The measured peak was 15,729,492 charged bytes. Live and abandoned reservations were zero at the managed sample. All owner and job counters were clear after stats. There were no retirements or timeouts. This peak covers the selected arrays only.

### What the clocks measured

| Observation | Milliseconds |
| --- | ---: |
| Scheduled caller, provider wall | 1,580 |
| First inner work event, provider CPU / wall | 978 / 1,007 |
| Inner wave, application clock | 306 |
| First operation, application clock | 52 |
| Eight repeats, median / nearest-rank p95 | 14.5 / 19 |
| Each of the 15 holds, including the deliberate wait | 97 |
| Denial / sibling / abort before headers / abort during read / upstream fault | 4 / 32 / 84 / 90 / 12 |
| Full recovery / two subsequent sends | 2 / 15 / 13 |

The internal wave used Date.now(). Cloudflare's [deployed timers](https://developers.cloudflare.com/workers/runtime-apis/performance/) advance at I/O boundaries. The inner 52 ms cannot measure the CPU consumed by the first operation. The caller event and the first work event have different boundaries. Do not sum overlapping observations or compare these inner timings with independent request round trips. Eight repeats give a sample maximum for p95. This run establishes neither a latency distribution nor total billed CPU.

### Coverage and limits

The app recorded 15 sends with the expected per-operation binding routes. Provider events covered 11 of those sends. Missing dependency events were slots 26, 27, 30 and 31. The provider also delivered 11 inner app events, covering slots 0 through 8, ready and slot 24. No separate event arrived for the outer /single request. Its [caller](../../experiments/private-pressure/single-call.mjs) required HTTP 200 before accepting the report. All 23 captured events, including the caller, matched the deployed version for their role. No estimate replaces the missing samples.

The three Workers had public and preview URLs disabled. All 24 downloaded module digests, bindings and active versions matched before scheduling. The primary caller observer reported an error while removing its tail after capture. Both caller reports had already arrived. The schedule was removed and all three temporary Workers were verified absent by name and ID. A separate caller tail check found no remaining caller or tail. Wrangler was logged out.

Keep the direct burst and paced splits inconclusive. The [binding limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#limits) still need to be respected. The 35 distinct context objects here do not establish how Cloudflare accounts for nested invocations, whether independent requests share an isolate, or whether cancellation propagates from external clients. Use this uncached nested control for like-for-like comparisons only. Retain the ordinary placement question separately.
