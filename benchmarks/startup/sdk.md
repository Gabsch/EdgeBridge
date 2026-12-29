# Where does the first SDK request spend time?

**Host startup led every marked trial by wall time.** On the packaged [greeting](../../sdk/template/App/HelloApi.cs),
the interval from `StartHost()` through `HostReady()` was the largest wall
interval in all 18 marked processes. It also had the most workerd CPU in 17
of 18. Host startup and the first dispatch together accounted for a median
**71.0% of first-request wall time and 57.0% of process CPU**, taking the
share within each marked trial first.

This is the SDK template on local workerd with the default `base64-v1`
transport. The figures describe this workload alone. They cannot explain a
specific hosted invocation or predict how a provider will charge CPU.

## What ran in each interval?

Medians in milliseconds from [the retained trials](sdk.json). Each column
shows the median of individual intervals. Only the raw intervals within a
trial add up to its total.

| Interval | Wall | Workerd CPU | Leader CPU | Included work |
| --- | ---: | ---: | ---: | --- |
| admit | 3.156 | 2.489 | 2.489 | Start sample, send GET, request admission, startup preflight and first checkpoint |
| noop | 0.684 | 0.331 | 0.331 | A second adjacent checkpoint with no application work in between |
| runtime | 71.614 | 148.189 | 70.678 | [Load the runtime](../../src/EdgeBridge.Runtime.Mono/load.mjs), including local assembly loading, `dotnet.create()` and setting module imports |
| entry | 20.950 | 126.541 | 19.479 | Install timer hooks and run the managed entry point that registers configuration |
| exports | 22.766 | 118.949 | 17.288 | `getAssemblyExports` and lookup of the managed worker host |
| host | 164.200 | 359.406 | 161.100 | Start the ASP.NET Core host and wait until ready |
| dispatch | 123.464 | 154.043 | 118.477 | Bind the transport, run the first request including scheduling, routing and JSON, receive and validate the response |

CPU is a time window across **all** workerd threads. Work that began during
runtime creation can keep running during later intervals. For example, the
entry window saw 126.541 ms of process CPU in 20.950 ms of elapsed time.
Charging that CPU directly to the consumer's configuration code would be
misleading. The leader column covers only the Linux thread whose TID matches
the process ID. Neither clock identifies a managed method or separates V8
compilation from execution.

The [managed follow-up](README.md#inside-workerhoststartasync) split
[WorkerHost.StartAsync](../../src/EdgeBridge.Runtime.Mono/WorkerHost.cs)
at builder creation, service configuration, Build, application configuration
and app.StartAsync. Compare against the stock control within each batch.

## What did measurement change?

| Median ms | Wall | Workerd CPU | Leader CPU |
| --- | ---: | ---: | ---: |
| Stock process startup through listen | 80.992 | 94.267 | |
| Marked process startup through listen | 80.230 | 93.760 | |
| Stock first request | 404.709 | 913.704 | 392.333 |
| Marked first request | 421.157 | 915.062 | 398.022 |
| First request paired change | +23.044 | -6.043 | +10.828 |
| Stock second request | 10.722 | 6.868 | 6.227 |
| Marked second request | 11.737 | 8.058 | 7.264 |
| Second request paired change | +1.228 | +1.190 | +1.093 |

Changes are medians of marked minus stock **within each pair**. Adding
checkpoints changes execution. Each acknowledgement suspends the Worker
and can change background scheduling. The adjacent checkpoint measures
one such round trip. Subtracting six copies would leave other effects
unaccounted for. Keep the unmodified measurement as the baseline. The
second GET checks reuse with a different name and no additional markers.
One follow-up request per process gives no steady-state estimate.

## Measurement and replay

The [script](sdk.py) uses the [existing runner](../run.py) to verify and
copy the same manifest twice. Every insertion in the disposable
[Worker entry module](../../src/EdgeBridge.Cloudflare/index.js) requires
exactly one matching anchor. Only the marked copy gains a loopback service
binding and six awaited checkpoints. Each sends a fixed label to the
local meter, which samples the process before replying HTTP 204. No
request data or callback is retained in Worker globals. The meter's
state is local to one process trial.

The runner alternates stock-first and marked-first pairs. Each of the 36
fresh processes opens one HTTP/1.1 connection after listen, then serves
two distinct names. Inputs match across each pair. All 72 responses passed
HTTP 200, JSON content type with UTF-8 charset, length and exact 30-byte
body checks. A failure, misplaced checkpoint or missing sample stops the
run. The data includes every pair with no retries.

Each timing vector stores nanoseconds in wall, process CPU, leader CPU
order. The client takes sequential samples of its monotonic clock, Linux
[`schedstat` field 1](https://docs.kernel.org/scheduler/sched-stats.html)
for the leader and workerd's process CPU clock. Wall time includes sampling,
loopback I/O and client validation. Process CPU excludes the client.
Process startup covers launch to the listen event, with CPU sampled just
after it. The preconnection gap is outside the request windows. Filesystem
caches may be warm. The client could schedule on nine logical CPUs.
Competing load and host quotas are unknown.

Check the patch anchors and negative controls, then replay the stored data
with Python 3.11+ from the repository root.

```bash
python3 -B benchmarks/startup/sdk_test.py
python3 -B benchmarks/startup/sdk.py benchmarks/startup/sdk.json
```

For fresh measurements use Linux with readable per-thread scheduler
statistics and the [benchmark toolchain](../README.md#reproduce-locally).
The measured SDK sources match `3dba5a39c0f2b45da13401a65f8a6a704b7b9465`.
The report records the verified bundle digest, both entry hashes, runtime
versions and compatibility flags. Build once, keep the machine idle, and
write to a new file.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
lab=$(mktemp -d)
git archive HEAD | tar -xf - -C "$lab"
cd "$lab"
bash benchmarks/build.sh bundle
python3 -B benchmarks/startup/sdk.py bundle new.json --pairs 18
python3 -B benchmarks/startup/sdk.py new.json
```
