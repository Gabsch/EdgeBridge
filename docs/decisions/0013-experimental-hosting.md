# 0013. Qualify compilation and connection lifetime independently

**Proposed, 29 December 2026.** Scope limited to opt-in research. The current portable HTTP application and supported toolchain stay unchanged. These results concern local workerd on [3dba5a3](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465). They do not advance the [hosted qualification gate](https://github.com/Gabsch/EdgeBridge/issues/28).

## Decision

**Cloudflare → Microsoft → EdgeBridge.** First identify which requests can avoid dispatch, which platform capabilities can supply the required mechanism and what remains inside the managed process. Then reuse the corresponding Microsoft APIs, JS and upstream tests. Write an adapter only for a demonstrated gap. Enforce the application contract, authorization and regression checks throughout. A fast result cannot waive a missing guarantee.

### Compilation is a property of the published application

Keep the stock interpreter and scheduler as the default. Use [the compilation study](https://github.com/Gabsch/EdgeBridge/pull/83) to select additional experiments by workload.

| Candidate | Observed on the local JSON greeting | Next decision |
| --- | --- | --- |
| Relinked interpreter | 16.9% fewer module bytes with similar warm latency | Test where package size matters. |
| Guarded dispatch | Median 6.077 to 1.000 ms with the same stock runtime | Check fairness, cancellation, overlap and pressure with real bindings. |
| Guarded Mono WASM AOT | Median 0.582 ms, p95 1.627 and p99 3.583. About 5.11× raw JS. Mean process CPU 28.1% below guarded interpretation and module bytes 2.24× stock. | Test CPU-heavy work and the full middleware workload before selecting a mode. |

The guarded AOT greeting still uses ASP.NET Core. The separate scoped POST reached 1.256 ms guarded interpreter p50. There is no AOT POST number. Never infer hosted capacity or cost from loopback percentiles or whole-process RSS. Keep the 0.5 ms and 2× JS hypotheses open. The [platform's limits](https://developers.cloudflare.com/workers/platform/limits/) for isolate memory, startup, CPU and package size need distinct evidence.

The SDK's Mono AOT mode retains interpreter fallback. .NET Native AOT is a separate question. A custom build changes the binary, native glue and boot resource layout. The experiment binds a reviewed application to those outputs and checks each boot asset. A general solution needs independent build provenance, reproducibility, tamper controls and a runtime identity check. Preserve the stock hash gate. Do not accept a replacement hash from the same untrusted bundle.

### A connection needs its own lifetime

The [interactive study](https://github.com/Gabsch/EdgeBridge/pull/84) showed that a long poll can complete while the SignalR application still has work. The original handler completed the client handshake but never reached the tested managed callback in the observation window. Starting the same Microsoft handler via a returned task outside the first poll's synchronization context allowed the example to run. This diagnostic leaves application work outside the per-request scheduler. Keep it confined to the no-external-I/O fixture.

| Lifetime | Owner and necessary guarantees |
| --- | --- |
| Fetch invocation | EdgeBridge owns bounded HTTP adaptation, cancellation, scoped I/O and cleanup. No borrowing a completed invocation's bindings or response. |
| SignalR connection | Microsoft owns the protocol, transports and connection task. A host adaptation needs a routable, bounded execution lifetime, fair wake-ups, cancellation, expiry, cleanup and validated binding access across polls. |
| Blazor circuit | Microsoft owns rendering, scoped services, event dispatch and pause/resume. Preserve the stock client. Test unrelated sessions, rejected state, teardown and retrieval separately. |
| Object instance | Cloudflare owns addressability and object lifetime. An isolate can serve multiple objects. The measured module singleton spanned two distinct object incarnations. A tenant boundary needs explicit authorization and partitioned ownership. |
| Recoverable data | The application selects data via framework persistence APIs. A provider must guarantee purpose, caller, partition, key lifecycle, retention, integrity and revocation as appropriate. |

The controlled restart restored a selected service property after a successful pause, with the original browser still alive and matching test keys. A separate unpaused connection's token failed after process loss. Replacing the keys prevented resume. This is reconstruction of selected data. It establishes no general crash recovery, distributed persistence or WebSocket hibernation guarantee.

First qualify the existing [Cloudflare inventory](../cloudflare-inventory.md) for per-instance state and transport. A raw WebSocketPair exchanged a message. The buffered HTTP adapter returned 501 on upgrade. Compare native socket ownership and Durable Object lifetimes with Microsoft's public features, including [HybridCache for persistent circuit state](https://learn.microsoft.com/aspnet/core/blazor/state-management/server?view=aspnetcore-10.0). Keep protocol and component semantics in Microsoft code. Check retention, workload limits and shutdown under pressure before proposing any production transport.

## Exit criteria

* [Research A](https://github.com/Gabsch/EdgeBridge/milestone/6) needs matched application workloads and measured deployment capacity before any toolchain recommendation can change defaults.
* [Research B](https://github.com/Gabsch/EdgeBridge/milestone/7) needs a qualified connection owner, host affinity, protection provider and repeated failure testing before any support claim. A release must scope each supported transport and recovery mechanism explicitly.
* The [Cloudflare investigation](https://github.com/Gabsch/EdgeBridge/issues/47) precedes the [Microsoft review](https://github.com/Gabsch/EdgeBridge/issues/49) and the [conditional envelope decision](https://github.com/Gabsch/EdgeBridge/issues/73). Neither experiment requires an envelope rewrite.
