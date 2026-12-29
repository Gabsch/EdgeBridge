# EdgeBridge readiness review

**29 December 2026.** Continue source trials with a bounded JSON API. Hold a general-purpose package preview. A private deployment can already run an ASP.NET Core pipeline on Mono without Kestrel. The most important qualification gap is a combined hosted run under overlapping work, cancellation and memory pressure.

This review covers the [#66 source](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465), the [independent captures](https://github.com/Gabsch/EdgeBridge/issues/1#issuecomment-8188972330) and the [later first-dispatch experiment](https://github.com/Gabsch/EdgeBridge/pull/69). Each capture has its own build identity. The stages below are [engineering targets](../ROADMAP.md#delivery-sequence), separate from historical milestone names or package releases.

| Target | What works | Evidence still needed |
| --- | --- | --- |
| 0.1 to 0.4 foundation | Custom Fetch server, request ownership, asynchronous dependency, cancellation, shared application assembly, local template and publish profile | Retain these as regression gates on each runtime upgrade. Consumer code must still observe the [HTTP limits](../sdk/README.md). |
| **0.5 hosting** | Direct Workers reproduced the integrated Lab and five Orders calls through a private inventory binding. Private Sites exercised owned binary transfer and timer recovery with a fixture. | One pinned consumer on direct Workers with a real dependency, overlapping bodies, aborts, faults and recovery. Measure hosted resources. |
| 0.6 authentication | Local independent processes exercised authorization, verifier-backed identity and cookies. | [Default Data Protection](../experiments/state/README.md) fails on the pinned Worker. Test keys do not establish production custody, rollover or revocation. |
| 0.7 providers and state | A [SQLite Durable Object](../experiments/shared-state/README.md) passed local contention and restart tests. | Live binding permissions, rotation in an already running isolate, stale writers, outage behavior and lifecycle. |
| 0.8 transport | Owned binary bodies are opt-in. Larger bodies can benefit. A bodyless request still carries JSON metadata. | A hosted same-build comparison, bounds across all live copies, and measured end-to-end benefit before changing the default. |
| 0.9 migration | Compatibility report, upstream tests and a [protected document application](../experiments/documents/README.md) exposed real defects. | Successful authenticated requests with a real hosted store, broader upstream cases and a repeatable support report. |
| 1.0 decision | No release implied. | Clean external consumer, supported feature matrix, resource limits, dependency notices, upgrade and rollback evidence. |

## Cloudflare → Microsoft → EdgeBridge

This is the order for investigating new work. Existing ASP.NET Core behavior, security policy and regression tests apply from the start. Revisit the platform whenever the workload or available guarantees change.

### 1. Find work Cloudflare can handle

**Automatic at the transport boundary, explicit where behavior varies.** Fetch owns HTTP delivery, TLS and connections. EdgeBridge owns bounded HTTP feature conversion, per-invocation I/O and response completion. ASP.NET Core owns application policy. The [publish checker](../sdk/capabilities.md) supports nine kinds of declared policy and compares the deployment, revision, ingress, method and path. It runs only when requested. It cannot discover provider settings or verify that a claim is authentic.

The [provider decision](decisions/0011-providers.md) requires equivalent behavior first. The [gzip comparison](../experiments/delegation/README.md) found different empty output and a larger managed allocation for a host-backed view on compressible text. The [routing comparison](https://github.com/Gabsch/EdgeBridge/pull/69) found that replacing AddRouting with AddRoutingCore broke a regex route. Benchmark a host-backed implementation behind the smallest suitable .NET abstraction only after its contract passes. Keep requested middleware and explicit failure behavior intact.

Review [Workers Cache](cloudflare-inventory.md) as a separate delivery option. Start with an explicitly public immutable representation. A cache hit can skip the entire Worker, including authorization. Check variation across hosts and entry paths, identity, HEAD, expiry and purge before interpreting speed. Do not infer a guarantee from the existence of a Cloudflare feature or from a different ingress.

### 2. Match the remaining work to Microsoft’s implementation

**Working for the runtime, with two upgrade risks.** The packer [validates the inputs](../src/EdgeBridge.Sdk/validate.mjs) and [adds a single scoped import](../src/EdgeBridge.Sdk/pack.mjs). On the pinned build the import adds 49 bytes. The rest of the generated loader, native JS, runtime JS and Mono Wasm retain their original bytes. [Runtime startup](../src/EdgeBridge.Runtime.Mono/load.mjs) uses Microsoft's resource loader, runtime creation and import registration. The launcher uses the managed entry point and exported methods. ASP.NET Core still owns routing, services and middleware.

The [loader test](../tests/loader-modes/probe.mjs) checks the running runtime's product version, Git hash, Release build and single-thread mode. It exercises wrong identities in a disposable probe. The application MVID identifies a different artifact. Test both. These checks cover eight loader combinations across two application builds, native and fallback byte decoders, and two local Worker modes. They add no per-request inspection.

Two dependencies remain sensitive to the [exact Microsoft implementation](microsoft-js.md). The host supplies a precompiled WebAssembly module and the adapter recognizes the runtime's timer and background callback shapes. On upgrades, repeat the stock negative control, initialization and ownership tests. Test the managed assembly buffer path separately from native module loading. Prioritize a public module input and wake scheduler contract before expanding private integrations.

**Where the rule meets a limit.** On the [local streamed HTTP workload](decisions/0009-owner-http.md), the stock browser transport completed 4/96 and 5/96 overlapping calls. The explicit binding-backed handler completed 96/96 per mode. Retain the application's named client and delegating handlers. Use the Worker adapter only for explicitly configured destinations. A successful direct Orders `ORIGIN` test does not qualify the separate `HTTP_ORIGIN` handler.

#### Prefer upstream behavioral tests

**Useful, currently opt-in.** The [Microsoft harness](../experiments/upstream/README.md) uses three unchanged xUnit classes and preserves original application code with fixture and launcher adaptations. The 29 December rerun matched the [stored results](../experiments/upstream/local.jsonl) byte for byte. There were 25 distinct cases, all GET. Each passed on its original Microsoft host, Kestrel and both local workerd configurations. All 37 intentionally wrong results failed as expected. Keep the 100 positive executions separate from the [25 EdgeBridge portability cases](../tests/compatibility/corpus.json).

The suite found two defects worth keeping in default CI. The authority adapter lost a literal numeric-looking host before routing. A response writer flush during OnStarting caused a second start. The [HTTP tests](../tests/http/authority.test.mjs) and [server tests](../tests/http-server/Program.cs) retain regressions. The [standard verification script](../eng/verify.sh) runs these regressions. It does not fetch or run the entire pinned upstream subset.

Give the upstream suite a separate read-only CI job with its pinned inputs, package locks and exact test-name checks. Keep deployment credentials out of it. Add a body-bearing case such as Microsoft's [JSON POST round trip](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/RouteHandlerTest.cs#L20-L58). This example constructs TestServer in the method. Report any adapted test separately from unchanged assertions. Include both negotiated transports, unsupported cases, runtime revision and original test identity in the compatibility report. Retain EdgeBridge-specific lifetime, overlap and pressure tests.

### 3. Keep EdgeBridge responsible for the remaining gap

The [first-dispatch traces](https://github.com/Gabsch/EdgeBridge/pull/69) recorded 36 to 40 ms in request metadata initialization and decoding for a bodyless GET. That observation alone cannot justify a new envelope. A public cache hit may remove the request entirely. A personalized route may still need every field. Measure these paths separately before deciding whether to change the bridge.

## Order of work

1. **Qualify a bounded hosted workload.** Combine [#28](https://github.com/Gabsch/EdgeBridge/issues/28) response reservations, cancellation, timers and a real private service binding on one revision. Include an over-budget request, a small successful sibling, an upstream fault and recovery. Check callback and scope counts, no leaked owners or reservations, and no partial body on rejection. Require evidence that overlapping requests shared the target isolate. Record isolated samples separately. The existing 16 MiB reservation ceiling covers selected arrays only.
2. **Complete the [Cloudflare review](https://github.com/Gabsch/EdgeBridge/issues/47).** Check the whole inventory and any changes. Measure requests that [can avoid Mono](https://github.com/Gabsch/EdgeBridge/issues/71), then the [work inside remaining requests](https://github.com/Gabsch/EdgeBridge/issues/72). Cover [state and warm rotation](https://github.com/Gabsch/EdgeBridge/issues/45). Repeat until each applicable candidate has evidence or a documented limitation and retest condition. Leave unresolved choices open.
3. **Revisit Microsoft using the resulting workloads.** Review [JS and .NET APIs](https://github.com/Gabsch/EdgeBridge/issues/49), expand [upstream coverage](https://github.com/Gabsch/EdgeBridge/issues/48) beyond GET and connect observations to [#34](https://github.com/Gabsch/EdgeBridge/issues/34). Include positive and negative controls. A denial from a fixture with a fixed identity provides no evidence of deployed login security.
4. **Decide on [request metadata](https://github.com/Gabsch/EdgeBridge/issues/73) only if a gap remains.** Compare total first-use and repeat costs for the same application. Preserve HTTP validation, cancellation, ownership, application JSON and disposal. Keep the current implementation if an alternative only moves the cost.
5. **Before an authenticated preview**, qualify protected state, configuration rotation and failure policy on independent instances. Repeat the real document workflow with synthetic data. Report which hosts and entry paths were exercised.

## Recheck locally

Use the [repository toolchain](../README.md#run-all-development-checks). The last command retrieves pinned Microsoft sources and test dependencies. It runs a synthetic authentication fixture on loopback only.

```bash
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
export IN_PROCESS_WASM=1
bash test.sh --foundation
bash tests/compatibility/run.sh
node --test tests/providers/*.test.mjs
bash tests/providers/run.sh "$PWD"
bash experiments/upstream/run.sh
```
