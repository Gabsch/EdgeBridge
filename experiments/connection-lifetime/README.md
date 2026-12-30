# SignalR connection lifetime after a lost poll

[Research #78](https://github.com/Gabsch/EdgeBridge/issues/78) on [b334ea6](https://github.com/Gabsch/EdgeBridge/commit/b334ea6f9baf77f496da2ed0f62ca4de0057e3b0), 29 December 2026. **Loopback only.** An aborted poll, a disconnected SignalR application, a disposed scope and a collected object are four different observations. The last Worker request ended before the inactive connection expired. Disposed scope markers persisted after collection.

This extends the [stock handler stall and wrong-instance controls](../hubs/README.md). Kestrel uses the standard SignalR handler. Both workerd modes use the same experimental [ConnectionOwner](../hubs/ConnectionOwner.cs) as before. Its returned task remains under framework control, but runs outside the HTTP synchronization context. Keep that registration and the deliberately stale operation in this disposable fixture. No HTTP queue, validation, cancellation or deadline rule changes.

## Reproduce

Follow the [Linux prerequisites](../../README.md#run-all-development-checks) with curl and Chromium. Run from the repository root. These commands opt into downloading Playwright and Microsoft's SignalR browser client. To reuse an installed browser, skip the Chromium installation and set `HUB_CHROMIUM` to its executable.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
npm install --prefix .devtools --no-save --package-lock=false --ignore-scripts playwright@1.62.1
.devtools/node_modules/.bin/playwright install chromium
NODE_PATH="$PWD/.devtools/node_modules" bash experiments/connection-lifetime/run.sh
# Optional longer observation on plain workerd, without hub I/O
HUB_LINGER=1 NODE_PATH="$PWD/.devtools/node_modules" bash experiments/connection-lifetime/run.sh
```

[run.sh](run.sh) builds a fresh SDK consumer, verifies the archive and script digests, and compares the shared [app](Hubs.cs) DLLs before trimming. The manifest must include SignalR Core and exclude Kestrel. The [driver](verify.cjs) starts a separate process per host and scenario. Kestrel exits before any Worker starts. Only the local synthetic service binding can reach the fixed test origin. Reports omit addresses, IDs, tokens, request contents and exception text.

## What the probes distinguish

1. **HTTP cancellation.** Microsoft's client uses long polling with a two-second poll timeout. A test relay waits until middleware reports exactly one tagged GET in progress, resets that server-facing TCP socket and blocks every later send, including DELETE. The driver requires cancellation within one second. On Kestrel it observes the managed request-aborted callback and completed middleware. On workerd it observes the dispatcher cancellation without entering Mono and verifies the managed callback later. Closing a healthy sibling can also abort its last poll, so counts are checked after every reset before the graceful stop.
2. **Expiry without traffic.** Set SignalR's disconnect timeout to one second. After the only client drops, wait 3.2 seconds with no requests. In each Worker a passive JS observer reads two integers pushed by the managed disconnect and disposal callbacks. Its `/owners` endpoint never calls the app. Compare it before and after the wait, then enter Mono via `/stats`. The current test explicitly expects stalled cleanup while idle. If that changes, requalify the behavior. Kestrel has no passive observer, so the first post-wait read is its observation boundary.
3. **Expiry under load.** Keep one independent browser connection active through six resets. Require a distinct scoped identity for each victim, the same sibling identity before and after every expiry, and 19 completed calls. The sibling invokes once just after each cut, then keeps polling. During the wait for cleanup only the passive observer polls workerd. Kestrel uses managed counters. Require one connection-aborted callback, one disconnect and one scope disposal per lost client, a stale token returning 404 and a healthy sibling invocation. Finally require DELETE 202 for the sibling, stale-token rejection, balanced request scopes and a working origin. Each standard scenario has a 45-second watchdog.
4. **I/O ownership.** A live Worker HTTP request uses the actual `IWorkerOrigin` against a fixed synthetic service before and after the trial. A new service from the cloned connection scope must fail with `Missing Worker invocation.` A deliberately retained first-poll service must fail with `Inactive invocation` after that request's scope has been disposed. Neither may enqueue work against a sibling. The two positive calls account for all four origin jobs. [Kestrel](Kestrel.cs) uses a deterministic managed stub. The matched `no-hub-io` trial omits the retained exchange and both hub calls to the service.
5. **Reachability.** Track up to seven pairs of scope markers through weak references. After each cycle, call `GC.Collect()` and `GC.GetTotalMemory(true)`, then count surviving targets. A plain object left only in a weak reference by the previous sample must be gone. The sibling is still live during the cycle samples. Sample again after stop. `allocated` is process-wide cumulative managed allocation from `GC.GetTotalAllocatedBytes(true)`. It includes the diagnostic requests and differs between hosts. `collected` is the managed heap estimate after requested collection, in bytes. Neither measures isolate memory or determines retaining paths.

## Observations

[evidence.jsonl](evidence.jsonl) records the local run. Debian 13 x64, Release, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, EdgeBridge packages 0.4.0-alpha.2, workerd 2026-12-17 with V8 16.0.141.12. The header records the checked browser and tool versions and the base Worker flags. The node variant also enables `nodejs_compat`.

After 3.2 seconds with no traffic the Worker observers still reported zero disconnects and zero disposed connection scopes. HTTP owners, queued jobs, running jobs and outstanding HTTP exchanges were already zero. The first subsequent managed read saw a disconnect and disposal. Kestrel also reported both on its first post-wait read.

In the repeated runs, the driver measured elapsed time from each TCP reset through observing HTTP cancellation, then through observing disconnect, connection abort and disposal. Times include observation overhead. Allocation and heap changes span six resets between the baseline with one healthy sibling and the last sample with that sibling still connected. The last column counts first-poll and connection marker pairs after the sibling stopped.

| Host | Hub I/O probes | Cancellation ms | Cleanup ms | Allocated bytes | Heap change in bytes | Pairs after stop |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Kestrel | yes | 6 to 14 | 1226 to 1846 | 3,235,728 | +68,680 | 0 |
| Kestrel | no | 5 to 16 | 1391 to 1864 | 3,281,376 | +69,016 | 0 |
| plain | yes | 6 to 13 | 1367 to 1785 | 2,044,544 | +89,024 | 7 |
| plain | no | 7 to 22 | 1470 to 2221 | 2,002,344 | +86,920 | 7 |
| node | yes | 5 to 11 | 1177 to 1770 | 2,032,584 | +89,024 | 7 |
| node | no | 5 to 14 | 1146 to 1739 | 1,950,440 | +86,920 | 7 |

Across all nine standard scenarios the clients completed 117 hub calls and the relay reset 39 TCP connections. All 45 SignalR connections signaled cancellation, disconnected and disposed their scopes once. All 472 marked transport request scopes were released. Each stale poll returned 404. Kestrel also signaled two HTTP cancellations while gracefully stopping the siblings. Both Worker modes together reported 559 HTTP owners started and finished. No queued, running or outstanding jobs remained and the dispatcher reported no timeout or retirement.

The most important unresolved observation is **retention after disposal**. Only the healthy sibling's marker pair survived each collection on Kestrel. Workerd samples grew from one pair to seven, even when the hub skipped both I/O attempts. The unrelated weak target cleared. Identify the retaining paths next, then repeat under a bounded connection owner. These samples cannot establish a permanent leak.

In the [optional delayed check](linger.jsonl), plain workerd repeated the no-hub-I/O scenario. After stopping the sibling, the driver issued 90 further managed reads at half-second intervals, collecting again every tenth read. All seven marker pairs still survived at 46.989 seconds after the initial post-stop sample. The unrelated weak target cleared each time. This run uses a 100-second watchdog and is excluded from the standard totals.

## Why the boundaries matter

Microsoft's [long-poll dispatcher](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionDispatcher.cs#L723-L784) creates a fresh service scope and copies items from the first request. The [connection context](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionContext.cs#L254-L298) disposes that scope. The first request marker must already be disposed at every hub call. Neither a fresh scope nor a copied reference grants authority to use an invocation. [WorkerHost](../../src/EdgeBridge.Runtime.Mono/WorkerHost.cs) assigns the request identity and the [dispatcher](../../src/EdgeBridge.Runtime.Mono/dispatch.mjs) rejects a retired one.

The [connection manager](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionManager.cs#L157-L214) scans inactive connections on a one-second timer. EdgeBridge's [Mono wake callbacks](../../src/EdgeBridge.Runtime.Mono/mono-wakes.mjs) need an owner to supply turns. The idle and sibling results are consistent with that scheduling model. An observer that repeatedly enters managed code can hide the idle failure.

A private host still needs affinity across negotiation, sends and polls, an explicit bounded wake or expiry policy, and a valid operation owner for any host I/O. Route all requests for a connection to one live owner. Reject stale tokens on owner loss. Keep warm rotation and state recovery under [#45](https://github.com/Gabsch/EdgeBridge/issues/45). Compare any new wake policy against [Microsoft’s scheduling code](../../docs/microsoft-js.md) under [#49](https://github.com/Gabsch/EdgeBridge/issues/49). Test connection limits separately from the buffered response reservations in [#28](https://github.com/Gabsch/EdgeBridge/issues/28). [Object restart](../interactive/README.md) is a separate loss boundary.

This test does not qualify hosted behavior, authentication, eviction, production resource limits or WebSockets. The application assembly is rooted for discovery and publish emitted IL2026 for SignalR custom awaitables. The client and framework are real, and the assertions are local. The upstream suite was not executed.

## Expiry after the first poll, 30 December 2026

The [paired graceful-stop control](../connection-graphs/README.md) isolated the synchronization context captured when the first GET enters SignalR. This follow-up uses the existing Microsoft client, TCP relay, real local binding and HTTP dispatcher. The fixture enables managed metrics in the Worker build. The SDK and its HTTP owner rules are unchanged.

```bash
# From the repository root with the tools above installed
HUB_EXPIRY=1 NODE_PATH="$PWD/.devtools/node_modules" bash experiments/connection-lifetime/run.sh
node experiments/connection-lifetime/check-expiry.cjs
```

For an offline client use SIGNALR_ARCHIVE with an absolute path to the same pinned tarball. Both the archive and extracted client must match the existing digests. The expiry run uses both workerd modes. Kestrel remains in the standard comparison. Use separate processes for each trial. The local fixture holds at most seven transient transport IDs to recognize the first GET and repeated stale polls. Only scalar counters and weak observations enter the report.

| First GET control | Framework stops out of 20 | Connection objects reachable at final samples | Scope disposals | 3 s wake in plain and Node |
| --- | ---: | ---: | ---: | --- |
| Wrapped handler, unchanged context | 0 | 20 | 20 | 408, 408 |
| Wrapped handler, clear on entry | 20 | 0 | 20 | 200, 200 |
| Stock handler, clear on entry | 20 | 0 | 20 | 200, 200 |

[Recorded run](expiry.jsonl) on workerd 2026-12-17. Six combinations of mode and handler each ran four scenarios. Scope disposal, SignalR's active-connection decrement and reachability are three separate observations. The first-GET control clears the current synchronization context only during the call to the downstream delegate. It restores the original context before awaiting. This is diagnostic. The handler and its continuations still need an explicit lifetime for production.

* **Idle.** After losing the sole active poll the HTTP owner drained. During 3.2 seconds with no traffic the passive observer saw no disconnect or disposal. Further managed traffic allowed disposal in all six trials. The unchanged wrapped control still had no framework stop.
* **Short wake.** A fresh HTTP owner used the real binding and supplied managed turns with a linked 120 ms budget. All six timed out with 408. The next 3.2 seconds of idle time produced no cleanup. A second wake was refused with 409.
* **Long wake.** The same request with a three-second budget saw disposal in all six cases. The four first-GET interventions observed a stop and returned 200 after 1,514 to 1,580 ms. Both unchanged controls timed out waiting for the stop. This experiment supplies a fresh request manually. It establishes no autonomous wake or persistent connection owner.
* **Active sibling.** Six lost polls per run. Each sibling preserved its scoped value across all resets and closed normally. With the intervention, one live connection remained through the overlap samples and zero after stop. The unchanged control reached seven. The managed heap estimate after requested collection rose by 89,624 bytes in both unchanged trials and 10,776 in each intervention. This single series includes the driver requests and does not measure total isolate memory.

All 60 scopes disposed once, 576 transport request scopes balanced and 1,212 HTTP dispatches finished. The 54 lost polls took 4 to 23 ms to observe cancellation at the dispatcher. All 132 hub checks passed. Fresh HTTP calls reached the synthetic origin. Hub attempts using the cloned scope or the retired first request still failed as intended. No hub acquired a live binding. Keep #78 open for a bounded connection owner, deliberate scheduling of expiry and a valid I/O contract.
