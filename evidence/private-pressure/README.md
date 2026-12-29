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

## Direct Workers

Awaiting a private run of this exact build. The earlier [direct Orders observation](../qualification/README.md) and private Sites observations cover different workloads. Neither supplies the missing pressure evidence. Keep #28 open.

## Offline verification

Run `node evidence/check.mjs` and `node --test experiments/private-pressure/check.test.mjs`. They compare the recorded inputs and observations, including the managed masks, binding phases, per-slot timing consistency and cleanup. Negative cases cover a split, missing markers, partial headers and leaked bytes including a UTF-8 BOM. A split cannot hide a separately observed corrupt response. The checks cannot authenticate the original host.
