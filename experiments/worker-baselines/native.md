# Does Mono WebAssembly AOT close the gap?

Local Linux x64 follow-up to the [two workload comparison](README.md), 29 December 2026. Runtime and SDK sources come from [3dba5a3](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465). This experiment changes compilation and scheduling independently. All SDK runs retain the same greeting source, full ASP.NET Core routing, generated JSON, EdgeBridge request ownership and original adapter modules. The direct Mono control still calls the synchronous export and omits the HTTP framework. The AOT build is Mono WebAssembly AOT. No .NET Native AOT toolchain was used.

## Greeting results

The [raw run](native.json) checks 16,980 responses from 60 fresh processes, including eight outstanding requests, a route miss and a recovery per process. Each row pools 1,536 serial warm requests. Listen and first are separate medians in milliseconds. CPU covers all server threads per warm request, RSS covers the whole process. See the [clock and client details](README.md#method-and-limitations).

| Target | Listen / first ms | Warm p50 / p95 / p99 ms | p50 vs raw JS | Mean CPU µs | Peak MiB | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Raw JS | 30.25 / 1.39 | 0.114 / 0.176 / 0.294 | 1.00× | 71.51 | 60.80 | 378 |
| Hono | 29.05 / 2.18 | 0.122 / 0.174 / 0.289 | 1.07× | 78.57 | 65.78 | 19,378 |
| Direct Mono | 70.09 / 181.21 | 0.262 / 0.753 / 3.252 | 2.30× | 588.31 | 160.43 | 5,105,980 |
| Kestrel | 198.92 / 63.66 | 0.080 / 0.186 / 0.310 | 0.71× | 88.20 | 62.16 | 130,143 |
| Stock | 113.56 / 524.16 | 6.077 / 9.257 / 17.820 | 53.38× | 2,486.78 | 190.86 | 8,523,391 |
| Stock guarded | 91.41 / 431.76 | 1.000 / 2.692 / 4.723 | 8.78× | 1,241.15 | 191.40 | 8,523,414 |
| Relink | 79.78 / 436.20 | 6.161 / 8.707 / 12.939 | 54.11× | 2,547.60 | 177.01 | 7,079,242 |
| Relink guarded | 74.11 / 455.51 | 1.013 / 2.724 / 5.736 | 8.90× | 1,360.08 | 177.46 | 7,079,265 |
| AOT | 155.99 / 363.86 | 5.565 / 7.391 / 12.700 | 48.88× | 1,949.71 | 228.66 | 19,125,769 |
| AOT guarded | 144.56 / 348.04 | 0.582 / 1.627 / 3.583 | 5.11× | 892.45 | 228.64 | 19,125,792 |

## What changed?

- **Scheduling dominates this greeting.** Keeping the stock runtime and enabling the guard reduced warm p50 from 6.077 to 1.000 ms. Holding the default scheduler fixed, AOT reduced p50 by 8.4%. With guarded dispatch, the AOT reduction was 41.8% and mean warm process CPU fell 28.1%. The AOT process median was lower in all six paired rounds under each policy. Six rotations cover only part of the ten possible start positions.
- **The remaining gap is measurable.** Guarded AOT reached 0.582 ms at p50, ranging from 0.532 to 0.724 ms across process medians. That is 5.11× raw JS and 4.79× Hono using unrounded observations. Neither the 0.5 ms nor the 2× research target was reached. The ratio of mean CPU to raw JS was 12.48×. Loopback and client overhead affect latency ratios.
- **AOT front-loads work.** Guarded AOT reduced median first HTTP time by 19.4% but increased the time to listen. The median of each trial's combined listen and first HTTP durations, excluding connection setup, moved from 513.16 to 496.69 ms. The two separate medians in the table cannot be added to reconstruct that statistic.
- **Relinking is the size candidate.** Relative to stock it reduced module bytes by 16.9% with little change in pooled warm latency. AOT produced 2.24× as many bytes as stock. Keep stock as the default. Prioritize a relinked deployment trial if size matters, and a guarded AOT trial for work that benefits from lower warm CPU.

## Reproduce

Follow the [baseline setup](README.md#reproduce) for Node, the benchmark package dependencies, Python and workerd. Follow [the native build instructions](../mono-aot/) on a separate SDK copy. Set NATIVE_SDK to that absolute SDK directory. Keep the original SDK first on PATH for the controls. Both digest sets are specific to these builds.

```bash
kit=experiments/worker-baselines
scratch=$(mktemp -d)
DebugType=None DebugSymbols=false bash "$kit/build.sh" "$scratch/build"
bash experiments/mono-aot/greeting.sh "$scratch/native"
taskset -c 6-8 python3 -B "$kit/matrix.py" "$scratch/build" "$scratch/measured.json" --native "$scratch/native"
python3 -B "$kit/report.py" "$scratch/measured.json"
```

The second run rebuilds the baseline with SDK package debug symbols disabled to match the native feed. Each run has its own JavaScript, direct Mono, Kestrel and stock SDK controls. Compare within a run. Native publishing changes the WebAssembly binary, generated native glue, boot manifest and trimmed assemblies together. A comparison cannot attribute the entire difference to one optimization. The matrix pins all four additional module sets by digest after verifying each manifest. It also checks the HTTP, dispatch, startup, wake, Worker and entry modules against the appropriate stock control. Changed builds require a fresh provenance review.

## Deployment questions

Cloudflare [documents](https://developers.cloudflare.com/workers/platform/limits/#worker-size) a 64 MiB uncompressed bundle allowance on the observation date. The three SDK module sums are below that number. This compares local file sizes only. A matching deployment must still check Wrangler upload accounting, top-level startup, CPU on the first request and later requests, peak isolate memory and recovery under load. A process may exceed the isolate memory figure through native code and other allocations. Neither the local RSS nor the local all-thread CPU clock determines plan compatibility.

Carry the selected compilation modes into the scoped POST, asynchronous binding, authentication and protected document workloads before deciding on a default. In particular, a quick greeting says nothing about cancellation or fairness with slow dependencies. Avoid using the warm latency ratio as a billing estimate.
