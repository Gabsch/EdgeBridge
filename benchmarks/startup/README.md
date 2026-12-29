# What makes the first request expensive?

**29 December 2026.** The first ASP.NET Core call did most of the waiting in the original Lab even after Mono and asynchronous interop were running. A managed 404 moved most of that delay to an earlier request. Counting both requests erased the apparent improvement. Keep the unmodified application as the baseline.

Three local experiments used **126 fresh workerd processes**. All 342 responses satisfied their checks. No deployed code changed.

| Question | Control | Observation |
| --- | --- | --- |
| Which path incurs the delay? | [Original Lab](lab.json), seven unmodified modules | First ASP.NET Core dispatch took the most wall time in all 18 split trials. Initial Mono and synchronous work had the most all-thread CPU in 17. |
| Does the SDK show the same pattern? | [SDK greeting](sdk.md), 18 stock and instrumented pairs | In marked runs, host startup plus first dispatch accounted for a median 71% of wall time and 57% of process CPU. |
| Where does host startup spend time? | [Managed checkpoints](host.json), 18 new pairs | Builder creation, Build and StartAsync each occupied about 32 ms wall time. No single one consistently dominated. |

A private Cloudflare [capture for #1](https://github.com/Gabsch/EdgeBridge/issues/1#issuecomment-8188972330) contained two Lab CPU samples of 664 and 9 ms without an unambiguous mapping to requests. The local measurements explain a plausible source of variation. They cannot assign those events, reproduce the provider CPU meter or set a production budget.

## Original Lab

[The driver](lab.py) used the original routes. Each block used a fresh process for each of three sequences. All six orderings ran three times. The request windows begin after connection setup and end after reading each response. They exclude client-side result checks. Process launch to listen was separate, median 84.74 ms across 54 processes.

| Sequence, in request order | Wall ms p50 | Process CPU ms p50 | Leader CPU ms p50 |
| --- | ---: | ---: | ---: |
| Pair 1. /verify Edge37 | 392.44 | 950.30 | 383.42 |
| Pair 2. /verify Worker92 | 17.43 | 14.99 | 10.89 |
| Split 1. /sync Edge37 | 132.43 | 543.47 | 129.35 |
| Split 2. /async Edge37 | 26.11 | 70.25 | 25.25 |
| Split 3. /api/probe/Edge37 | 244.54 | 371.42 | 234.95 |
| Split 4. /verify Worker92 | 19.73 | 11.44 | 10.62 |
| Prime 1. /sync Edge37 | 131.20 | 506.67 | 127.24 |
| Prime 2. /async Edge37 | 24.13 | 81.64 | 22.45 |
| Prime 3. /api/missing | 212.76 | 339.83 | 209.52 |
| Prime 4. /api/probe/Edge37 | 49.77 | 53.19 | 46.87 |
| Prime 5. /verify Worker92 | 14.75 | 6.34 | 6.01 |

The first sequence verifies both full challenges. The other sequences split the first challenge into real requests. Their final request is the first use of the combined wrapper in that process. The driver requires the same managed identity, exact JSON values, sequence, scope and one disposal. For the 404 it also requires an empty body and the scope and disposal headers. This proves the miss entered the [managed pipeline](../../runtime/Server.cs) without reaching the matched handler.

Within blocks, the matched request after a 404 was faster in **17 of 18** cases, median decrease 189.37 ms. The median change for **404 plus hit compared with hit alone** was **+16.74 ms elapsed and +24.21 ms process CPU**. The first dispatch includes host startup, routing, middleware, scope management and response completion. A miss can also give background work more time. The experiment cannot assign all of the difference to one component. These are separate requests, so their times cannot reconstruct a single /verify call.

Each cell summarizes 18 observations. The script's nearest-rank p95 is the maximum at this sample size. In one primed trial the matched request took 361 ms. Keep that outlier. The [clock definitions and limitations](sdk.md) apply here too. All-thread CPU includes compilation and other concurrent work. The leader is the Linux thread with the process ID.

The runtime sources at `e8a3d2c` and `3dba5a3` are identical. This rebuild reported `f56db99d-e196-4b86-ba5c-b4dc628f098d`. Five module hashes match the direct capture. The loader and assembly payload differ. Compare the direct run only with its own local replay.

## Inside WorkerHost.StartAsync

[The coarse SDK experiment](sdk.md) changed only the JS entry module in a copy. The follow-up [build script](host.py) inserts seven managed checkpoints in a disposable archive and builds a new bundle. The [driver](sdk.py) adds the corresponding JS import and the existing six JS checkpoints to the marked copy. It compares the input modules, loader and application resource metadata, allowing the generated payload and four affected managed images to vary. It requires identical native Mono bytes. Neither diagnostic adds instrumentation to published SDK sources.

| Marked interval, 18 trials | Wall ms p50 | Process CPU ms p50 | Leader CPU ms p50 |
| --- | ---: | ---: | ---: |
| Enter managed startup | 7.407 | 34.512 | 6.898 |
| Adjacent managed checkpoint, no app code | 5.375 | 12.146 | 4.927 |
| WebApplication.CreateEmptyBuilder | 31.593 | 72.628 | 30.095 |
| Server, services, consumer configuration and host policy setup | 5.968 | 7.741 | 4.381 |
| builder.Build | 32.237 | 53.906 | 29.862 |
| Middleware and configureApp | 17.456 | 24.557 | 16.296 |
| app.StartAsync | 33.536 | 48.515 | 32.040 |
| HostStarted through HostReady and final JS checkpoint | 2.245 | 2.311 | 0.904 |
| First dispatch through response verification | 90.718 | 113.630 | 86.126 |

In this detailed run the `host` field covers only the final readiness interval. In the coarse run it covers all of host startup. Among the five managed setup steps, StartAsync took longest by wall time in nine trials, CreateEmptyBuilder in five and Build in four. Builder creation saw the most process CPU in all 18. Concurrent runtime work can overlap this interval. Service registration is too close to the adjacent control to isolate precisely.

The stock first request in this batch took 315.526 ms at the median, compared with 336.290 ms marked. Median within-pair changes were +9.789 ms elapsed and -3.937 ms CPU. The earlier batch saw a stock median of 404.709 ms on the same input bundle. Compare pairs within each batch. Suspensions, extra interop, trimming and machine load can all affect these observations.

**Next experiment.** Split the first dispatch around context creation, pipeline execution, response generation and disposal. Compare a terminal response, a routed response and generated JSON with the same bytes. Retain the full request, raw timings, cancellation and ownership checks. A change should reduce end-to-end work while preserving those checks before we consider enabling it.

## Reproduce

Run the offline checks on Python 3.11 or newer. CI replays all three records without timing thresholds.

```bash
python3 -B benchmarks/startup/sdk_test.py
python3 -B benchmarks/startup/lab.py benchmarks/startup/lab.json
python3 -B benchmarks/startup/sdk.py benchmarks/startup/sdk.json
python3 -B benchmarks/startup/sdk.py benchmarks/startup/host.json
```

For fresh runs use the [repository toolchain](../README.md#reproduce-locally) on Linux with readable task scheduler statistics. Run from a clean Git checkout containing these diagnostics. Use the same HEAD for all builds. The recorded runs used Linux x64, SDK 10.0.405, .NET 10.0.16, Node 24.24.0, workerd 2026-12-17 and Python 3.12.16. The recorded Lab used compatibility date 2026-01-01 without flags. The SDK used the same date with new_module_registry and enable_request_signal, default Base64 transfer and the stock greeting.

```bash
set -euo pipefail
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
export DOTNET_ROOT="$(dirname "$(readlink -f "$(command -v dotnet)")")"
export IN_PROCESS_WASM=1
work=$(mktemp -d)
git archive HEAD | tar -xf - -C "$work"
bash "$work/runtime/run.sh"
bash "$work/benchmarks/build.sh" "$work/bundle"
python3 -B benchmarks/startup/host.py "$work/detailed"
python3 -B benchmarks/startup/lab.py "$work/runtime" "$work/lab.json"
python3 -B benchmarks/startup/sdk.py "$work/bundle" "$work/sdk.json"
python3 -B benchmarks/startup/sdk.py "$work/bundle" "$work/host.json" --host "$work/detailed"
```

The marked build requires a local measurement binding and changes managed interop. Use it only with this diagnostic.
