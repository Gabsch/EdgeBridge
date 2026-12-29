# SignalR long polling across Worker invocations

[Research #78](https://github.com/Gabsch/EdgeBridge/issues/78) on EdgeBridge `3dba5a39c0f2b45da13401a65f8a6a704b7b9465`. **Disposable loopback test only.** A genuine ASP.NET Core hub completes bidirectional invocations on local workerd if the connection handler starts outside the first HTTP request's synchronization context. This demonstrates a lifetime mismatch. The test adapter has no production ownership or resource guarantees.

## Reproduce

Follow the [Linux prerequisites](../../README.md#run-all-development-checks) with curl and a local Chromium browser. These commands opt into downloading Microsoft Playwright and the official SignalR browser client. No deployment, credentials or public endpoint are involved.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
npm install --prefix .devtools --no-save --package-lock=false --ignore-scripts playwright@1.62.1
.devtools/node_modules/.bin/playwright install chromium
NODE_PATH="$PWD/.devtools/node_modules" bash experiments/hubs/run.sh
```

Set `HUB_CHROMIUM` to an existing Chromium executable to skip the browser installation step. [run.sh](run.sh) checks SHA-256 for the npm archive and [Microsoft's MIT-licensed client](https://www.npmjs.com/package/@microsoft/signalr/v/10.0.11) before Playwright injects the unmodified browser script. No package install scripts are run. The same [hub](Hubs.cs) and source-generated JSON contract build for Kestrel and both Worker launchers. The harness compares the shared DLLs before trimming, roots the application assembly for method discovery, and verifies that the Worker includes SignalR Core and no Kestrel assembly. Kestrel exits before any Worker trial. Other outbound access from the Worker goes to a deny service.

## Evidence

Local run on 29 December 2026. SDK 10.0.405, ASP.NET Core and Mono 10.0.16, EdgeBridge source packages 0.4.0-alpha.2, Release, interpreter, Base64 request transport. Debian 13 x64, Node 24.24.0, Playwright 1.62.1, Chromium 149.0.7827.0, SignalR browser client 10.0.11, workerd 2026-12-17 and V8 16.0.141.12. Worker compatibility date 2026-01-01 with `new_module_registry` and `enable_request_signal`. Repeat both variants with and without `nodejs_compat`.

| Host and handler | Observed |
| --- | --- |
| [Kestrel](Kestrel.cs), framework handler | Two connections, two graceful disconnections, five hub calls |
| [Stock Worker](Stock.cs), both modes | Negotiated and completed the handshake. Invocation remained pending with zero connected, disconnected or invocation callbacks at 5.5 seconds. |
| [Experimental Worker](Worker.cs), both modes | Same results and callbacks as Kestrel across polls. Another workerd process returned 404 for the same live poll token. |

[verify.cjs](verify.cjs) requires Microsoft's client to complete `start()` on Long Polling. The negative control must still be connected with at least two successful sends and four completed polls including setup. A generic timeout, rejected call, broken transport or failed startup fails the test.

Two independent browser contexts overlap. They invoke `Add`, observe their own `Updated` callbacks and check return values against connection-local state. The respective sequences are 5, 8 and 40, 42, 41. The two-second poll expires during a 2.6-second idle interval. Both clients must observe another successful poll and continue. Stopping the first client leaves the second usable. Each graceful stop requires HTTP DELETE 202, the expected disconnect counter and an expired poll token returning 404. Cookies, connection IDs and poll URLs are excluded from the report.

An early run observed a POST return 404 during shutdown. [The client starts its close send without awaiting it](https://github.com/dotnet/aspnetcore/blob/v10.0.11/src/SignalR/clients/ts/signalr/src/HubConnection.ts#L344-L355) and the [transport issues DELETE](https://github.com/dotnet/aspnetcore/blob/v10.0.11/src/SignalR/clients/ts/signalr/src/LongPollingTransport.ts#L156-L182). A race between them is plausible. The harness requires all active calls and polls to succeed. It reports at most one late POST 404 per connection after stop begins and still requires the DELETE, disconnect and stale-token checks. Further trace work is needed to classify that final send.

## What changes between the two Workers

[ASP.NET Core's HTTP connection context](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/common/Http.Connections/src/Internal/HttpConnectionContext.cs) starts one application task and immediately flushes the initial poll. Later polls use the same connection. The [hub handler](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/server/Core/src/HubConnectionHandler.cs) awaits the handshake before dispatching hub callbacks. EdgeBridge's [scheduler](../../src/EdgeBridge.Runtime.Mono/RequestScheduler.cs) drains only the current request's queue and retires it at request completion. A continuation captured on that context can outlive its owner. The observed stall and the same-handler scheduling comparison support this explanation. No individual continuation was traced.

[ConnectionOwner](ConnectionOwner.cs) returns the task from `Task.Run(() => base.OnConnectedAsync(connection))`. The framework still owns its application task, transport, protocol and hub logic. The test changes which synchronization context the handler starts on. It creates no extra Mono thread. Work that bypasses the scheduler falls outside its request guarantees. The hub performs no application I/O, stores only an integer in `Context.Items`, and uses a short test poll interval. Keep this registration out of production.

The [upstream client tests](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/SignalR/clients/ts/FunctionalTests/ts/HubConnectionTests.ts) cover invocation results and server callbacks. Here the original client and server run against local assertions. The upstream TypeScript suite has its own server fixture and was not executed.

## Remaining work

The wrong-host control makes connection affinity a requirement. Qualify routing, managed connection ownership, deadlines, cancellation, abrupt disconnect cleanup, eviction, bounded resources, authentication and isolation under host I/O before any support claim. Returning a task from the experimental wrapper does not establish those guarantees. Publish emitted IL2026 for custom awaitables in SignalR hub method discovery. Test larger applications separately. This trial uses HTTP long polling only and establishes no WebSocket or Blazor circuit guarantees.
