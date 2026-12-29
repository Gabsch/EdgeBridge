# Can we recommend a preview?

**27 December 2026. Continue source trials. Hold the public package preview.**
The unmodified template produced the right bytes on every request. On this
machine the median first HTTP request took 403 ms. A warm serial request took
5.590 ms. Changing only when the dispatcher checks for completion cut most of
that second number in a separate experiment. At eight outstanding requests the
benefit was smaller. The managed host still needs a measured deployment budget.

**29 December follow-up.** The [direct Workers reproduction](https://github.com/Gabsch/EdgeBridge/issues/1#issuecomment-8188972330) succeeded. The [first-request experiments](startup/README.md) separate local runtime loading, host startup and first dispatch. The original measurements below remain unchanged.

These are observations for one tiny JSON API. They say little about an
application that uses a database, waits on a binding or serves large documents.
There is no throughput, billing or production capacity claim.

The [guarded dispatch follow-up](../docs/decisions/0007-guarded-dispatch.md) compares the greeting with sustained asynchronous inventory requests. It keeps the original timer policy as the default. The measurements below remain the original baseline.

## Same request, three local implementations

All three served `GET /hello/Case000001` and the same sequence of other
ten-character names. Success required HTTP 200, `application/json; charset=utf-8`
and the exact 30 bytes `{"message":"Hello Case000001"}` for that input.

* [JavaScript](workload/js.mjs) routes the request and stringifies the DTO.
* [Direct Mono](workload/mono.mjs) uses the same JS routing, then calls a
  synchronous [C# export](workload/Greeting.cs) with source-generated JSON.
* [The template](../sdk/template/App/HelloApi.cs) runs the ordinary ASP.NET Core
  handler via the packaged Fetch server. Routing, binding, serialization,
  lifecycle management and the request scheduler are included in this path.
  Subtracting the Mono number would not isolate framework execution time.

[Raw local data](results/local.json) covers 18 fresh processes per target.
Each served one first request, 16 warmups, 128 serial requests and 128 requests
in waves of eight. Each row below has **0 errors in 4,914 responses**.
Warmups count toward correctness only.

| Target | Process and modules to listen, ms p50 (range) | First HTTP, ms p50 (range) | Warm serial, ms p50 / p95 / p99 | Warm waves, ms p50 / p95 / p99 |
| --- | ---: | ---: | ---: | ---: |
| JS | 34.592 (28.244 to 53.986) | 1.323 (1.095 to 4.615) | 0.167 / 0.303 / 1.309 | 0.465 / 0.872 / 1.902 |
| Mono | 67.764 (54.393 to 141.398) | 162.908 (136.895 to 476.855) | 0.236 / 0.476 / 1.599 | 1.008 / 1.863 / 3.366 |
| ASP.NET Core | 88.655 (78.833 to 175.763) | 403.362 (365.678 to 1700.003) | 5.590 / 9.416 / 20.099 | 9.085 / 14.149 / 71.020 |

One first request took 1.7 seconds. The 71 ms warm p99 at width eight also
deserves attention. All samples, including outliers, are retained. The 2,304
observations per warm column share processes. Treat percentiles as descriptions
of this run. The report uses nearest ranks and skips tail estimates below 100
observations.

| Target | Modules / managed assemblies | Raw bytes | Gzip sum, B | Mean CPU to listen / first, ms | Mean CPU per warm serial / wave request, µs | Max process RSS, MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JS | 1 / 0 | 378 | 286 | 29.707 / 1.429 | 191.59 / 70.94 | 60.89 |
| Mono | 8 / 10 | 5,105,758 | 1,944,233 | 81.584 / 579.166 | 374.77 / 171.19 | 174.02 |
| ASP.NET Core | 12 / 69 | 8,431,296 | 3,234,811 | 109.280 / 953.537 | 2,266.60 / 1,223.15 | 206.55 |

* **Startup** spans process creation to the workerd HTTP listen event.
  It includes config, module loading and process overhead. Pure module
  evaluation time is unavailable. The first request includes lazy runtime
  initialization. We preconnect sockets between these two measurements.
  Filesystem caches may be warm. Neither phase measures a provider cold start.
* **Latency** uses the client's monotonic clock from writing the GET to reading
  the final byte over persistent HTTP/1.1 loopback connections. Each wave writes
  to eight sockets before collecting responses, then drains before proceeding.
  Requests can overlap without executing managed code in parallel. The client
  and server share the machine. There is no open-loop arrival rate.
* **Resources** use Linux process CPU clocks summed across workerd threads.
  CPU can exceed wall time. Phase deltas include background work. The memory
  column is the highest sampled cumulative `/proc/PID/status` VmHWM over all
  phases and processes for that target. It covers the whole process, including
  V8 and native code. It cannot establish isolate heap usage or compliance
  with a provider memory limit. Gzip sizes sum separately compressed modules
  and exclude the manifest and notices. Providers may count uploads differently.

See the [byte conversion experiment](byte-conversion.md) for a separate comparison across four body sizes and a cold loader test.

## Is a timer on the critical path?

The [dispatcher](../src/EdgeBridge.Runtime.Mono/dispatch.mjs) waits before
calling the first managed tick. A tick can resolve the response promise, but
its completion handler updates `settled` in a later microtask. The loop can
already have started another wait.

[This diagnostic](timers.py) changes only the dispatcher in disposable copies of
the **same ASP.NET Core bundle**. No SDK, managed bytes or production defaults
change. Six fresh processes per variant each handled the same first request
and warmups followed by 64 requests per measured phase. The [2,610 responses](results/timers.json)
all matched. Each warm cell has 384 samples.

| Dispatcher | Serial, ms p50 / p95 / p99 | Waves, ms p50 / p95 / p99 |
| --- | ---: | ---: |
| Stock, remeasured | 6.006 / 8.568 / 11.221 | 11.108 / 16.285 / 22.152 |
| Give the promise handler a turn after each tick | 3.508 / 6.432 / 9.010 | 7.872 / 15.067 / 68.804 |
| Also allow one immediate first tick | 1.058 / 3.356 / 5.431 | 7.575 / 12.618 / 15.332 |

**Reject the unconditional immediate tick.** It failed the existing
[cancel-before-owner-turn test](../tests/dispatch/dispatch.test.mjs).
A request that queued an import and was then canceled still contacted the
upstream service once. The control expects zero calls. The diagnostic now
requires this exact failure for that variant, including the observed count.

The [follow-up](results/guarded.json) keeps the first wait if there is already
a queued host command. It repeats the same experiment with a fresh stock
baseline. Each variant must also pass the existing dispatcher tests.

| Dispatcher | Serial, ms p50 / p95 / p99 | Waves, ms p50 / p95 / p99 |
| --- | ---: | ---: |
| Stock, remeasured | 5.915 / 9.204 / 13.241 | 10.607 / 16.370 / 21.139 |
| Give the promise handler a turn after each tick | 3.519 / 6.237 / 11.329 | 8.553 / 41.416 / 119.285 |
| Also allow one immediate first tick if no I/O is queued | 1.129 / 2.951 / 6.718 | 8.078 / 13.268 / 18.392 |

All 2,610 follow-up responses matched. The guarded variant reduced the serial
median by 81% and the eight-lane median by 24% within this run. The intermediate
variant had a much higher p99 under overlap in both experiments.

The guarded change passed 15 dispatcher and startup tests in a disposable
source tree. Running `bash tests/compatibility/run.sh` there also passed the
25-case Kestrel comparison, real TCP resets before headers and during a body
read, fault and recovery cases, and request isolation under both workerd
configurations. These are correctness checks. Measure asynchronous latency
and fairness under sustained overlap before changing the production scheduler.
The guard has not been deployed.

## Separate observation on ChatGPT Sites

The existing private Cloudflare-backed Site runs [the inventory experiment](../docs/results/portability.json)
at application revision `e491406cd15f7aacbe0c8dec792811d5d8ade964`.
It has a different endpoint and an earlier build. We left the deployment
alone. [All 22 synthetic GETs](results/sites.json) to `/api/reverse/CaseNNNNNN`
passed the status, media type, reverse-uppercase output, revision, request
scope and single-disposal checks. A separate untimed `/verify` call confirmed
the expected managed assembly and runtime after the series.

| Client phase | n | Median total, ms | Range, ms |
| --- | ---: | ---: | ---: |
| First observation, isolate state unknown | 1 | 7041.827 | Single sample |
| Subsequent sequential calls | 9 | 3451.553 | 2772.009 to 4990.730 |
| Three batches of four client requests | 12 | 3127.812 | 3041.662 to 4137.013 |

Each request used a fresh curl 8.14.1 process from the Linux environment.
The recorded transfer times include the network path, proxy, connection,
TLS, access checks and response. These samples cannot identify where time
was spent, guarantee co-residency in one isolate or rank the three local
variants. The provider reports a 128 MB isolate limit for this environment.
Plan, configured CPU budget, effective compatibility flags, provider startup,
per-request CPU, peak isolate memory and provider-side concurrency were
unavailable. No direct Cloudflare account was used.

[hosted.py](hosted.py) is optional for maintainers of that exact diagnostic
deployment. It takes a new output filename and reads two lines from stdin,
the authorized HTTPS origin and the Sites authorization header value (blank
if unnecessary). Supply these from a trusted process. Never put credentials
in command arguments, files, shell history, CI or a public report. The output
contains only timings, status codes, validation results and verified build
identifiers. The public reproduction below needs no account.

## Reproduce locally

The input tree was the SDK merged at `210ef09dd689846b7b17961fe2deb5b25e1798a7`
plus this harness. Local feed `0.4.0-alpha.1`, .NET SDK 10.0.405, Mono and
ASP.NET Core 10.0.16, browser-wasm, Node 24.24.0, workerd package 1.20261217.1
(workerd 2026-12-17, V8 16.0.141.12), Python 3.12.16 on Debian 13 x86-64.
The client could schedule on nine logical CPUs. Host quotas and competing
load are unknown. Local workerd has no billing plan. We set no provider CPU
or isolate memory limits. Compatibility date `2026-01-01`, flags
`new_module_registry` and `enable_request_signal` on all targets.

Run from the root of a clean checkout with Python 3.11+ and the pinned
toolchain. The source archive avoids embedding a checkout revision in the
assemblies. The build normalizes temporary paths and omits debug symbols.
The consumer uses an isolated package cache and a local feed. The initial
tool and Microsoft package restores may require network access.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
lab=$(mktemp -d)
git archive HEAD | tar -xf - -C "$lab"
cd "$lab"
bash benchmarks/build.sh bundle
python3 benchmarks/run.py bundle local.json
python3 -B benchmarks/timers.py bundle timers.json
python3 -B benchmarks/timers.py bundle guarded.json --guarded
python3 benchmarks/report.py local.json --timers timers.json --guarded guarded.json
```

[build.sh](build.sh) checks identical native Mono bytes. [run.py](run.py)
verifies module identity, uses fresh temporary directories and rotates the
target order each round. The order of the two warm phases alternates.
The raw files store each phase's response times in `values` in send order,
wall and CPU times in nanoseconds and cumulative memory in KiB.
The digest hashes each manifest filename, a zero byte and its lowercase
SHA-256 hex string in manifest order. The hosted file uses microseconds.
A failed response stops that local comparison to avoid reusing a broken
connection. The report rejects incomplete trials or errors. No retries
or discarded latency samples enter the published distributions.

Recalculate just the checked-in evidence from the repo root with no restore.

```bash
python3 -B benchmarks/report.py benchmarks/results/local.json \
  --timers benchmarks/results/timers.json --guarded benchmarks/results/guarded.json \
  --hosted benchmarks/results/sites.json
```

[The CI check](check.sh) validates the saved data, exercises failing controls
and performs an independent source build and a smaller run on the runner
(six rounds, 64 samples per warm phase). Compare the digests and distributions
under `Fresh workerd measurement` in the job log. A different machine can
produce different times. CI enforces behavior and counts without time thresholds.

## Scope of the decision

1. **HTTP.** The [tested contract](../docs/decisions/0004-bounded-http.md)
   covers buffered bytes, routing, headers, query strings, JSON binding,
   scoped services, callbacks, cancellation and body suppression. Default
   budgets are 64 KiB in, 256 KiB out, 100 exposed headers and 16 KiB per
   direction, 8 KiB target, 64 active invocations and a ten-second deadline
   plus one second for cleanup. Excludes streaming, raw sockets, WebSockets,
   upgrades, CONNECT and trailers.
2. **Scheduling.** [Owner dispatch](../docs/decisions/0002-request-ownership.md)
   uses one managed context per request on single-threaded Mono and one
   sequential host operation per owner. The [binding](../sdk/README.md)
   handles small text exchanges. General HttpClient, detached or parallel work,
   thread-pool code and arbitrary `ConfigureAwait(false)` paths are unverified.
3. **Upgrades.** Keep [loader pins](../docs/decisions/0003-loader-and-startup.md)
   and the exact Microsoft toolchain until a candidate passes asset validation,
   startup and negative controls, both compatibility modes, isolation, Kestrel
   parity, disconnects and measurements. `bash eng/verify.sh` includes the
   [offline consumer upgrade](../tests/sdk/run.sh) from alpha.1 to alpha.2
   under the same .NET SDK. That upgrade exercises packaging only.
4. **Distribution.** Review [third-party notices](../THIRD-PARTY-NOTICES.md)
   for each release. Retain the adjacent `edgebridge-notices` directory with
   distributed builds, including Microsoft licenses and notices, and review
   application dependencies separately. The public observations omit
   generated code, private origins and provider configuration.
5. **Before preview.** Reproduce the same three builds on an authorized direct
   Worker, record its plan, limits and flags, and obtain provider-side startup,
   CPU and peak isolate evidence or bound them with supported measurements.
   Repeat the scheduler experiment against real asynchronous work and test an
   independently maintained consumer. Review any tag or package publication
   separately.
