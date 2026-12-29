# Blazor Interactive Server in server-side Mono WebAssembly

**Local proof of concept, 29 December 2026.** The same .NET 10 app ran on Kestrel, in a regular workerd Worker and through a local Durable Object. Two Playwright browser contexts clicked Microsoft's Razor counter over SignalR long polling. A scoped service retained a marked integer across a **coordinated pause and a complete workerd process replacement**. A live connection lost at that same boundary returned 404 on its old poll token.

This experiment uses the [static Razor control](../razor/README.md), [hub lifetime experiment](../hubs/README.md) and [disposable Data Protection fixture](../cookies/README.md). **Keep it on loopback.** It has no production key store, authentication, deployment policy, connection scheduler or supported recovery guarantee. It exposes test counters. Never use these routes for real users.

## Reproduce

Use the repository's [pinned Linux x64 build prerequisites](../../README.md#run-all-development-checks), curl and a local Chromium installation. In a clean checkout the following commands opt into downloading Playwright, Chromium, original Microsoft assets and a Microsoft test component. Downloads used for the app are checked against the hashes in [run.sh](run.sh). No generated binaries are committed.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
lab=$(mktemp -d)
npm install --prefix "$lab" --ignore-scripts --no-audit --no-fund playwright@1.62.1
"$lab/node_modules/.bin/playwright" install chromium
NODE_PATH="$lab/node_modules" bash experiments/interactive/run.sh --controls
```

With a compatible browser already installed, omit the browser installation and set `RAZOR_CHROMIUM` to its absolute executable path. Omit `--controls` to skip two extra negative-control publishes. The disposable consumer builds the same Razor library for both launchers and compares the pre-trim DLLs. It installs the local SDK packages in a fresh cache. The test removes the temporary project and keys. No account is needed.

For a separate two-partition control with four interactive clients and a forced object restart, see [the affinity experiment](../affinity/README.md).

## What ran where

1. [Live.razor](Live.razor) uses Interactive Server with prerendering disabled. Its initial HTML has no counter button. The interactive child is the unmodified [BasicTestApp CounterComponent](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/test/testassets/BasicTestApp/CounterComponent.razor). A second button increments a circuit-scoped [Stamp](Site.cs) and the managed observer's counter. The scope has a random identity and a single persistable property.
2. [Root.razor](Root.razor) starts Microsoft's original `blazor.web.js` with transport 4 (Long Polling). The server limits negotiation to that transport and sets two-second polls below the SDK's ten-second request deadline. The [Worker asset route](../razor/asset.mjs) returns the same Microsoft client bytes as Kestrel without entering Mono.
3. [verify.cjs](verify.cjs) checks the asset hash, removes the browser WebAssembly API before scripts run, blocks service workers and permits only the page, original script and Blazor endpoints on the selected loopback port. It observes successful HTTP sends, polls and the literal `JS.RenderBatch` method in response bytes. No JS protocol parser or counter implementation is supplied. Microsoft [handles the render batch](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/Web.JS/src/Platform/Circuits/CircuitManager.ts) and changes the DOM.
4. The test terminates Kestrel before the interactive Worker runs. Worker manifests must contain the Razor app, Components.Server, SignalR.Core and EdgeBridge, with no Kestrel assemblies. Each module is verified. General Worker outbound traffic goes to a deny service. The observer identifies X64 on Kestrel and Wasm on the Worker.

## Findings and falsification

| Probe | Required observation |
| --- | --- |
| Stock JSON behavior with the app rooted | HTTP 500 specifically for disabled reflection in Microsoft's server component serializer. Other 500s fail the control. |
| Enable JSON reflection alone | HTTP 200 with a server marker missing its sequence and protected descriptor. Microsoft's client rejected the malformed marker during diagnosis. |
| Reflection plus five framework assembly roots | Full managed events work. This is a conservative test profile. The minimum set of roots is unknown. |
| Two contexts on the same host | Independent scope IDs, connection tokens and sequences of 2 and 1. Both counters and scoped values match. Polls renew. No client-side Wasm or WebSocket. |
| Pause and resume while resident | New scope and new SignalR negotiation. The marked integer restores to 2. Microsoft's ordinary counter starts again at 0. Another click reaches 3. The second session stays at 1. |
| Graceful lifecycle | Three opens and three closes after pause, resume and final pauses. A separate live connection remains open for the forced-stop control. |
| Restart on the same port with the same test key | New PID and managed host, empty counters, old live poll token rejected with 404. The paused browser resumes the marked 3 in a new scope and increments it to 4. An additional pause closes that circuit. |
| Fresh process with unrelated keys | Negotiation, POST and GET succeed but resume returns false and no circuit opens. A fresh client works. This tests the observed outcome, without attributing it to a particular decryption exception. |
| Native upgrade boundary | [WebSocketPair](upgrade.mjs) accepts a local upgrade, responds to a fixed text message and closes normally. The SDK rejects a real upgrade to `/_blazor` with 501 before managed dispatch. |

The [recorded run](local.jsonl) used EdgeBridge [3dba5a3](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465), local packages 0.4.0-alpha.2, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Release trimmed browser-wasm interpreter, Base64, Node 24.24.0, Playwright 1.62.1, Chromium 149.0.7827.0, Debian 13 x64, workerd 2026-12-17 and V8 16.0.141.12. Compatibility date 2026-01-01 with new module registry, request signal and Node compatibility. Size sums cover the 13 SDK modules only. Add the test entry, provider, transport wrapper and Microsoft client for a full local payload. The trimmer emitted warnings including IL2026 and IL2104. Neither general trimming safety nor an AOT build of Blazor is established.

## Lifetime and security boundaries

* **Connection ownership.** The [experimental handler](../hubs/ConnectionOwner.cs) returns the task running the original hub implementation outside the first HTTP request's synchronization context. It neither owns an independent Worker invocation nor guarantees wake-ups while idle. There is no application I/O in the component. Do not rely on a past request's service binding, credentials, cancellation or `waitUntil`. Investigate a bounded, explicitly owned connection lifetime before considering support ([#78](https://github.com/Gabsch/EdgeBridge/issues/78)).
* **Object identity.** [The object entry](object.mjs) dispatches through the module-level host from the object's fetch handler. Both browser contexts use the first partition. Separate diagnostic reads alternate between two object addresses. In this run the two stable object incarnation IDs differed but the managed host stamp and counters matched. Module globals can span objects in an isolate. This configuration offers no tenant boundary. Follow [Cloudflare's instance guidance](https://developers.cloudflare.com/durable-objects/reference/in-memory-state/) and test instance-scoped ownership, admission and eviction in [#81](https://github.com/Gabsch/EdgeBridge/issues/81).
* **Reconstruction.** The surviving browser and test ring are essential here. [ComponentHub.ResumeCircuit](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/Server/src/ComponentHub.cs) accepts persisted state from the client or looks it up. No server-side durable store survived this test. Only selected data came back. A reload, unannounced crash before pause, hostile caller, expired payload, key rotation, distributed cache and replay prevention need separate tests. For [#82](https://github.com/Gabsch/EdgeBridge/issues/82), review Microsoft's [HybridCache support](https://learn.microsoft.com/aspnet/core/blazor/state-management/server?view=aspnetcore-10.0) against the provider contracts before adding any custom persistence.
* **Socket lifetime.** [Cloudflare WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) can discard application memory. A live socket alone cannot recreate SignalR or a Blazor renderer. [#80](https://github.com/Gabsch/EdgeBridge/issues/80) still requires ASP.NET Core WebSocket features, upgrade ownership, authorization, message boundaries, backpressure, bounded queues, close propagation and cancellation. The raw pair control only establishes platform availability.
* **Qualification.** This is a small behavioral test. It does not bound long-run retained memory, background work, idle timeouts, hosted CPU, real affinity, object eviction or concurrent capacity. The controls demonstrate separation for the tested contexts. They do not prove protection against a malicious client or support for arbitrary apps. Keep [#28](https://github.com/Gabsch/EdgeBridge/issues/28), [#43](https://github.com/Gabsch/EdgeBridge/issues/43) and [#47](https://github.com/Gabsch/EdgeBridge/issues/47) as independent gates.
