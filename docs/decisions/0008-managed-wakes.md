# 0008. Advance Mono timers during live Worker turns

**Decision, 28 December 2026.** The owner driver advances the pinned runtime's managed timer and background callbacks during startup, when a request enters and before each managed tick. Leave global JavaScript timers, the dispatcher deadline and the legacy comparisons alone.

## Reproduction

Run the following command at the repository root with the [pinned tools](../../README.md#run-all-development-checks).

```bash
TIMER_VERIFY=1 bash experiments/hosting/run.sh "$PWD" timers
```

The same harness accepts an older checkout as its first argument. Against the #38 merge, Kestrel passed and workerd reached the deadline on the first delay after the disposed 35 ms timer. The [original control](../../experiments/hosting/README.md) shows why the failure depended on the order of deadlines. The first request had ended. The shared timer queue expected its earlier wake to run, so a later deadline did not necessarily arm a new one.

## The two callbacks

The pinned browser runtime uses the Emscripten module's safeSetTimeout for three purposes. One named callback enters the .NET timer queue. A second named callback delivers background work, including work produced by simultaneous timer expirations. A separate WebSocket path schedules a closure. The first prototype handled the timer alone and still lost progress under overlapping delays.

The [packer](../../src/EdgeBridge.Sdk/validate.mjs) verifies the SDK bytes and identifies the two named call sites before emitting their names in the assembly manifest module. Changes to the pinned runtime require a new review. The SDK scripts remain byte-identical apart from the existing loader import. Post-publish rebundling or minification that changes function names is unsupported.

The [adapter](../../src/EdgeBridge.Runtime.Mono/mono-wakes.mjs) intercepts only those two callbacks on this Mono module. It retains a due time and the original timer callback, replacing the previous reservation when the SDK rearms. It returns no host timer handle. A separate truthy marker coalesces background requests until Mono itself clears its flag. Unrelated callbacks use the original scheduler. This is a private integration point for this specific build. It bypasses the normal Emscripten timeout trampoline for these callbacks. We keep the original Mono callbacks and require the non-exiting Worker runtime.

Each turn snapshots pending work before firing a due wake. Work scheduled by either callback waits for another turn. Advances are synchronous and bounded to one call of each kind. An idle isolate needs no keepalive. The next live turn can observe an overdue wake before starting a new request. Asynchronous Main, export lookup and server startup have their own bounded turns under the shared startup deadline. A scheduler error escapes the ordinary managed request failure handler and fails the affected runtime.

Mono owns timer semantics and cancellation. The [owner queue](0002-request-ownership.md) still delivers managed continuations. A global timer callback may run on another invocation's stack. Host streams and request-specific I/O must remain with their original owner. Do not start detached work or use timers as a durable background scheduler. An idle or evicted isolate gives no delivery guarantee.

## Local results

The [strict workload](../../experiments/hosting/verify-timers.mjs) uses a fresh packaged application with an asynchronous Worker entry point and the same pre-trim shared assembly as Kestrel. It checks same-request and cross-request delays, expired and longer primes, CancelAfter, two PeriodicTimer ticks, WaitAsync, eight mixed concurrent calls, a TCP reset with a live sibling and recovery. Worker processes must also return an empty 504 for a 30-second delay cut short by an independent four-second host deadline. Ordinary timed calls must all succeed.

On Linux x86-64, .NET SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12, Kestrel disposed all 19 observed scopes. Both dispatcher policies in both Worker configurations disposed all 20 scopes per process. Each recorded one reset, one deadline, no retirement and no pending owners, queued operations, running operations or managed requests. The [saved observations](../../experiments/hosting/verified-timers.jsonl) cover this run. Replaying all 22 earlier diagnostic configurations separately yielded 200 for both timed requests in each process.

This evidence covers active requests under local workerd. It does not qualify hosted environments, every ThreadPool API, arbitrary background services, or the browser HTTP transport. Track outbound ownership separately in #29.
