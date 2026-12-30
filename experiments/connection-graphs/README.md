# SignalR cleanup and the first long poll

[Research #78](https://github.com/Gabsch/EdgeBridge/issues/78) on [ec5e24c](https://github.com/Gabsch/EdgeBridge/commit/ec5e24cd316c9ffee876f3c0d0224408de9df60d), 29 December 2026. **Loopback diagnosis only.** The [lost-poll experiment](../connection-lifetime/README.md) saw disposed objects survive collection. This smaller comparison reproduces retention with graceful stops, then varies one scheduling decision at a time.

The first GET starts an application task that outlives that GET. In the scheduled cases Microsoft reported five connection starts and zero stops although all five hubs disconnected and all five scope markers were disposed. The observer saw five posts to retired first-poll queues. Removing that context only while entering SignalR on the first poll restored five stops and cleared every observed graph. This also worked with the original Microsoft handler.

## Results

[Main run](evidence.jsonl) across 30 cases and 150 successful invocations. Each row gives the result per host after five sequential clients. All rows ran on browser Mono in Chromium and in both local workerd modes. The first three also ran on native CoreCLR. In each column the three Mono environments agreed.

| Mode | Server, handler and scheduling | Late posts to first GET | SignalR stops | Connection objects still alive |
| --- | --- | ---: | ---: | ---: |
| test | Microsoft TestServer and framework handler | Unmeasured | 5 | 0 |
| fetch | FetchServer and framework handler | Unmeasured | 5 | 0 |
| wrapped | FetchServer and experimental handler | Unmeasured | 5 | 0 |
| scheduled | Wrapped plus unmodified RequestScheduler | Unmeasured | 0 | 5 |
| observe | Scheduled plus forwarding observer | 5 | 0 | 5 |
| first | Observe, clear context on first GET entry only | 0 | 5 | 0 |
| delete | Observe, clear context on DELETE entry only | 5 | 0 | 5 |
| both | Observe, clear context at both entries | 0 | 5 | 0 |
| stock-first | First GET control and original framework handler | 0 | 5 | 0 |

In the affected cases surviving connection counts progressed through 1, 2, 3, 4 and 5. Each clone, cloned service provider, disposed scoped marker and copied item followed the same pattern. The original HTTP contexts, their service providers, transient hubs and unrelated weak targets cleared. Managed HTTP owners returned to zero. No instrumented run reported a late post for another poll, POST or DELETE. An [independent TestServer-only build](testserver.jsonl) omitted the managed EdgeBridge references and completed another 20 cycles across the four hosts.

## How to read the result

- Microsoft's [long-poll startup](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionContext.cs#L462-L480) starts the application on the first poll. [ExecuteApplication](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionContext.cs#L632-L643) yields and awaits the connection delegate. The [experimental handler](../hubs/ConnectionOwner.cs) moves the delegate's work to `Task.Run`. Its caller can still capture the original request context.
- [DELETE](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionDispatcher.cs#L547-L578) starts disposal and returns 202. The [connection](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionContext.cs#L254-L399) can dispose its DI scope before the application finishes. The [manager](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionManager.cs#L243-L266) awaits disposal before [removing the connection and emitting stop metrics](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionManager.cs#L119-L142).
- [RequestScheduler](../../src/EdgeBridge.Runtime.Mono/RequestScheduler.cs) retires the HTTP owner's queue on completion. The phase counts, missing metric decrements and selective entry controls support a stranded continuation on that queue. They do not identify a callback by stack trace or establish a permanent GC root.

[Probe.cs](Probe.cs) uses the unchanged scheduler source. In the `scheduled` case the current context is the actual owner. The optional witness forwards posts back to that same queue and counts calls after the owner has finished. It never drains or redirects late work. The entry controls temporarily set the current synchronization context to null only for the synchronous call to the next middleware. They restore it in a finally block before awaiting the transport task. The original sequential run identified the first GET by request order. The current observer checks the transport identity separately for each test client.

The [driver](verify.cjs) uses Microsoft's unmodified SignalR browser client, its long-polling transport and an in-memory HTTP client adapter. Microsoft handles negotiation, handshake, invocation, serialization and shutdown. A successful cycle requires its own scoped result, a DELETE 202, one disconnect, one disposed marker and no pending dispatch. The driver requests GC and samples weak references after each stop. The series record cumulative counters or live targets at each of the five sample points. `starts` and `stops` count positive and negative deltas from `signalr.server.active_connections`. The Mono project enables metrics explicitly. Late posts and retained objects are observations, so a change in behavior warrants comparison with the saved series.

## Two clients on one runtime

This follow-up to [#89](https://github.com/Gabsch/EdgeBridge/pull/89) uses the [overlap driver](overlap.cjs) to hold both successful negotiation replies until both arrive. Either client can then make its first GET. Each synthetic slot, A or B, must present a distinct transport ID and keep that ID through DELETE. The observer retains just the slot and ID until DELETE. Only weak references track the first GET's managed scheduler owner and the connection. No connection IDs appear in the evidence.

The [paired run](overlap.jsonl) covers 36 cases and 72 connections on Chromium Mono and both local workerd configurations. Each case samples both clients together, then after stopping one client and invoking the survivor again, then after stopping the survivor. At the first sample both clients have a pending GET and the scheduler has two active HTTP owners. The survivor must return its original scoped marker. Both stop orders produced the same final result in each mode.

| Entry control | Late posts after both stops | Framework stops | Connections still reachable |
| --- | --- | ---: | --- |
| Observe only | A and B | 0 | A and B |
| Change DELETE entry only | A and B | 0 | A and B |
| Clear A's first GET context only | B | 1 | B |
| Clear B's first GET context only | A | 1 | A |
| Clear both first GET contexts | None | 2 | None |
| Clear both with the stock hub handler | None | 2 | None |

The first GET's scheduler owner remained reachable while a client with the original context stayed connected. After that client stopped, the observer recorded a late post and the owner cleared, even when the connection remained reachable. The two lifetimes are distinct. All cases ended with both scopes disposed and zero active HTTP owners. Scope disposal and an empty scheduler alone would have missed the failed shutdown. Stop counts come from the aggregate Microsoft metric. The per-client evidence comes from late posts, weak references and the staged shutdown.

## Reproduce

Use the [Linux development prerequisites](../../README.md#run-all-development-checks), unzip, Playwright 1.62.1 and Chromium. [run.sh](run.sh) is offline. It needs the local workerd binary, the SignalR npm archive, Microsoft TestHost 10.0.16 and the three pinned WASM SDK packages in the NuGet cache. The script verifies the TestHost package, browser archive and script digests before use. If required, prepare those dependencies separately in a network-enabled checkout.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
npm install --prefix .devtools --no-save --package-lock=false --ignore-scripts playwright@1.62.1
.devtools/node_modules/.bin/playwright install chromium
npm pack --ignore-scripts --pack-destination .devtools @microsoft/signalr@10.0.11
dotnet restore samples/Worker/Worker.csproj -p:InProcessWasm=false -p:Configuration=Release -m:1
dotnet new console -o .devtools/GraphTestHost --framework net10.0 --no-restore
dotnet add .devtools/GraphTestHost package Microsoft.AspNetCore.TestHost --version 10.0.16
```

Set `HUB_CHROMIUM` to an existing executable to skip browser installation. Run from the repository root.

```bash
export NODE_PATH="$PWD/.devtools/node_modules"
bash experiments/connection-graphs/run.sh .devtools/microsoft-signalr-10.0.11.tgz
OVERLAP=1 bash experiments/connection-graphs/run.sh .devtools/microsoft-signalr-10.0.11.tgz
TESTSERVER_ONLY=1 bash experiments/connection-graphs/run.sh .devtools/microsoft-signalr-10.0.11.tgz
```

The [browser project](Browser.csproj.in) publishes one trimmed, invariant interpreter payload per build for all three Mono hosts. Chromium uses Microsoft's stock loader. [Local workerd](workerd.mjs) uses EdgeBridge's checked loader and [timer and background turns](worker.mjs) with compatibility date 2026-01-01, `new_module_registry` and `enable_request_signal`. The node variant also enables `nodejs_compat`. Worker global outbound is blocked. CoreCLR runs the same C# fixture over standard input and output. Each case starts fresh. The header records the local tool versions. ASP.NET Core and Mono were 10.0.16 on Debian 13 x64. Publish emitted IL2026 for SignalR custom awaitables.

## Limits

This is a test of connection ownership. The adapter transports only the method, relative target and text payload required here. It bypasses the production HTTP codec, startup and request admission logic. The test drives scheduler ticks itself, makes no binding calls and exercises graceful stops. The [stock stall](../hubs/README.md), lost polls and idle expiry remain separate controls. The two labels are fixtures for a single pair on one runtime. A production design must own connection work explicitly, preserve HTTP isolation and cancellation, and authorize I/O on the correct invocation. Do not copy the temporary context change into an application or globally reschedule retired callbacks.
