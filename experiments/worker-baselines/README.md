# How far is a warm request from a JavaScript Worker?

Local Linux x64 experiment, 29 December 2026. Base [3dba5a3](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465). Use the same handler on Kestrel and the packaged EdgeBridge Worker. No changes to the shipping scheduler, body transport or generated JSON reader. Every request reaches the measured process. Cache hits and eliminated requests belong to [#71](https://github.com/Gabsch/EdgeBridge/issues/71).

## Two controls

* **Hello** reuses the [greeting](../../benchmarks/README.md) with GET /hello/Case000000 and varying names. Raw JS routes and stringifies. The [Hono route](hello-hono.mjs) uses its router and JSON helper. [Direct Mono](../../benchmarks/workload/Greeting.cs) runs a synchronous C# export with source-generated JSON after JS routing. Kestrel and both SDK variants run the original [template](../../sdk/template/App/HelloApi.cs).
* **Quote** posts a JSON order to /quote/Case000000 with a varying trace header. The [shared .NET handler](Quote.cs) has two middleware stages, scoped service resolution, route and JSON binding, an async yield, integer multiplication, source-generated JSON and scope disposal. [Raw JS](quote-js.mjs) and [Hono](quote-hono.mjs) implement those observable responsibilities with a [per-request object](quote.mjs), async middleware and a promise checkpoint. The JS object models request lifetime only. It has no DI container. The selected valid inputs are small positive integers. The JavaScript fixtures make no general .NET model binding or validation claim. No network dependency is simulated. Direct Mono has no HTTP pipeline and is omitted here.

The SDK comparison changes exactly the exported factory call in a disposable copy to enable [guarded dispatch](../../docs/decisions/0007-guarded-dispatch.md). This policy can run one immediate tick when no host operation is queued. It must still yield before retries. The previous asynchronous Orders regression is a reason to keep measuring both.

## Method and limitations

The [runner](matrix.py) uses the original [bundle verifier and process clocks](../../benchmarks/run.py). It rotates the target order and alternates workload order. Each trial starts a fresh process, connects a persistent HTTP/1.1 socket, then checks the first response, 16 warmups and 256 warm serial requests. Time spans the Python client call through the final byte, including loopback, header parsing and any Kestrel chunk decoding. It excludes result comparisons. The client and server share logical CPUs 6 through 8 via taskset. Affinity is not exclusive. Request latency includes the client floor. Results are descriptive and share processes.

Every success requires 200, exact UTF-8 JSON bytes and content type. Quote also requires the matching trace in the body and header. Untimed controls issue a wave of eight requests on separate sockets before collecting replies, check a 404 and finish with recovery. Quote additionally checks rejection of missing trace and malformed JSON, then expects one opened and one disposed scope per POST, including both rejections. An unrelated error or timeout stops the run. The wave checks parity under outstanding requests. It does not measure sustainable concurrency.

Process CPU includes all server threads and background compilation during the serial phase. Peak RSS is the largest sampled cumulative Linux VmHWM before the untimed controls. Workerd size sums uncompressed modules. Kestrel size covers the published app files and excludes the installed shared runtime. Local process launch, first HTTP, process CPU, RSS and file sizes cannot establish deployed startup, billed CPU, isolate memory, upload acceptance or cost. No provider quotas were set.

## Interpreter baseline

The [raw trials](local.json) cover 66 processes and 18,768 checked responses, including the negative controls. Six fresh processes per cell supply 1,536 pooled warm observations. Listen and first are separate medians in milliseconds. Warm times are nearest-rank percentiles. CPU is mean all-thread server CPU per warm serial request.

| Workload | Target | Listen / first ms | Warm p50 / p95 / p99 ms | CPU µs | Peak MiB | Bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Hello | Raw JS | 26.78 / 1.31 | 0.098 / 0.215 / 0.298 | 77.77 | 60.82 | 378 |
| Hello | Hono | 29.62 / 2.49 | 0.116 / 0.232 / 0.412 | 90.34 | 65.50 | 19,378 |
| Hello | Direct Mono | 57.92 / 152.71 | 0.220 / 0.478 / 1.834 | 489.54 | 158.25 | 5,105,980 |
| Hello | Kestrel | 194.39 / 57.53 | 0.098 / 0.363 / 1.450 | 125.79 | 62.43 | 130,143 |
| Hello | SDK default | 78.53 / 475.70 | 5.629 / 8.171 / 12.704 | 1,787.50 | 189.93 | 8,523,391 |
| Hello | SDK guarded | 79.97 / 436.08 | 0.885 / 2.525 / 5.280 | 1,160.91 | 189.26 | 8,523,414 |
| Quote | Raw JS | 25.64 / 1.41 | 0.148 / 0.276 / 0.747 | 118.87 | 66.73 | 888 |
| Quote | Hono | 28.40 / 2.65 | 0.143 / 0.288 / 0.815 | 133.22 | 69.34 | 20,065 |
| Quote | Kestrel | 188.21 / 87.15 | 0.138 / 0.290 / 0.505 | 161.97 | 64.55 | 153,695 |
| Quote | SDK default | 74.38 / 460.87 | 6.143 / 8.748 / 15.871 | 2,411.74 | 194.17 | 8,600,531 |
| Quote | SDK guarded | 81.65 / 404.73 | 1.256 / 3.529 / 7.378 | 1,737.67 | 194.69 | 8,600,554 |

Guarded dispatch brought the pooled greeting p50 below 1 ms. Its individual process medians ranged from 0.762 to 1.017 ms. The two guarded p50s were **9.01× and 8.48× raw JS** using the unrounded observations. Neither reached 2× or 0.5 ms. The default-to-guarded CPU reductions were much smaller than the latency reductions. The different routing and execution models prevent subtracting direct Mono from ASP.NET Core to isolate framework cost.

The build recorded one wall-clock sample each. Local publish of the greeting took 5.06 s for Kestrel and 22.37 s for the Worker. Quote took 4.89 s and 17.96 s respectively. These include implicit restore after offline feed preparation. Direct Mono publish after explicit restore took 12.60 s. Bundling the three additional JS fixtures took 19 ms after npm install. The machine was shared during builds. No build-time ranking should be inferred.

## Reproduce

Use the repository's [Linux toolchain](../../README.md#run-all-development-checks). The run used SDK 10.0.405, .NET and Mono 10.0.16, local EdgeBridge packages 0.4.0-alpha.2, Node 24.24.0, Hono 5.0.6, esbuild 0.28.2, Python 3.12.16 and workerd 2026-12-17 with V8 16.0.141.12. All Workers use compatibility date 2026-01-01 with new_module_registry and enable_request_signal. Omit taskset or choose three available CPUs as necessary. The output directory and record must be new.

```bash
kit=experiments/worker-baselines
python3 -B "$kit/test_matrix.py"
python3 -B "$kit/report.py" "$kit/local.json"
npm ci --prefix "$kit" --ignore-scripts --no-audit --no-fund
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
scratch=$(mktemp -d)
bash "$kit/build.sh" "$scratch/build"
taskset -c 6-8 python3 -B "$kit/matrix.py" "$scratch/build" "$scratch/new.json"
python3 -B "$kit/report.py" "$scratch/new.json"
```

[Hono](https://github.com/honojs/hono) and [esbuild](https://github.com/evanw/esbuild) are MIT-licensed local comparison dependencies pinned in the lockfile. No third-party source, generated JS or binaries are checked in. Keep the adjacent notices and Hono license with any generated output.

For the next comparison, preserve the two workloads and the existing [asynchronous service regression](../../tests/scheduler-load/run.mjs). Assess authentication, document operations, durable state, realistic CPU work and cancellation separately. Require response parity and resource evidence before changing any default.

[Compare matched stock, relinked and Mono AOT builds](native.md) with both scheduler settings.
