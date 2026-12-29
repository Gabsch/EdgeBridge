# EdgeBridge roadmap

**29 December 2026.** The hosting boundary, scheduling experiments, native Base64 and compatibility probes are on main. Keep the existing scheduler as the default. The [timer adapter](docs/decisions/0008-managed-wakes.md) and [opt-in HTTP handler](docs/decisions/0009-owner-http.md) pass local request lifetime checks. The [response budget](docs/decisions/0010-response-admission.md) also passes local pressure checks. [Private Sites observations](docs/hosted-qualification.md) cover timers and a synthetic HTTP responder. [Direct Workers](evidence/qualification/README.md) reproduced both Lab challenges and the Orders inventory binding. Combined pressure, cancellation and deployment resource budgets remain open. Continue source trials and hold the public package preview.

## Delivery sequence

The protected document workflow in #58 landed at `9728f13`. PRs #53 through #57 landed in order at `9cbeef8` following #50 through #52. They cover shared state, a separate ticket verifier, the MVC denial regression, session and stored cookies. The table below describes engineering targets. Existing GitHub milestones remain the historical record. Packaging, release tags, deployment and making a demo public remain independent decisions.

| Target | Work | Evidence to advance |
| --- | --- | --- |
| 0.5 hosting qualification | #1, #28, #29, #35 | Private smoke tests passed. The [burst and paced calls](evidence/private-pressure/README.md) both split before pressure. The single-invocation control passed. Establish placement for separate invocations before another full trial. Keep Sites fixtures separate. |
| 0.6 authentication | #31, #43 | Keep the unsupported default control. Require ordinary authorization, cross-instance cookies, rotation and a qualified production key lifecycle before claiming support. |
| 0.7 providers and state | #22, #44, #45 | [Provider contracts](docs/decisions/0011-providers.md), trusted configuration, shared state and documented consistency per route. |
| 0.8 transport costs | #25, #26, #33, #47 | Compare direct bytes, on-demand reads and provider-backed operations after behavioral parity. Report cold and warm outcomes separately. |
| 0.9 migration | #34, #46, #48, #49 | Analyze an existing project. Run an authenticated document workflow and pinned upstream tests. Minimize private runtime hooks. |
| 1.0 preview decision | All above | Repeat the deployment and support checks below with a clean consumer. Record exactly which configurations are supported. |

## Investigation order

**Cloudflare → Microsoft → EdgeBridge.** The delivery targets above describe product areas. Use this sequence to decide what to build across them. Keep the current application contract and tests active throughout.

| Step | Evidence to carry forward |
| --- | --- |
| [#28 hosted control](https://github.com/Gabsch/EdgeBridge/issues/28) | Keep the [uncached baseline](experiments/private-pressure/README.md). Investigate placement separately. Keep the original app, binding and barrier. Distinguish ordinary calls, explicit affinity and the single-invocation control. |
| [#47 Cloudflare passes](https://github.com/Gabsch/EdgeBridge/issues/47) | Check the full capability inventory. Measure [avoided invocations](https://github.com/Gabsch/EdgeBridge/issues/71), [work on remaining requests](https://github.com/Gabsch/EdgeBridge/issues/72) and [state across invocations](https://github.com/Gabsch/EdgeBridge/issues/45). Repeat for gaps in coverage. Record what still needs to cross into .NET. |
| [#49 Microsoft implementation](https://github.com/Gabsch/EdgeBridge/issues/49) and [#48 upstream tests](https://github.com/Gabsch/EdgeBridge/issues/48) | Match the remaining work to Microsoft JS, public .NET APIs and verified framework behavior. Identify any missing guarantee. |
| [#73 EdgeBridge decision](https://github.com/Gabsch/EdgeBridge/issues/73) | Change the internal envelope only for a remaining, measured problem. No new code is a valid outcome. |

## Readiness decision

[Current evidence and remaining risks](docs/hosting-readiness.md) place the project at 0.5 hosting qualification. Continue bounded source trials. Scope public support to the hosts and entry paths that pass. The later authentication, state and migration experiments inform that decision but remain separate from release qualification.

## December qualification work

[PR #60](https://github.com/Gabsch/EdgeBridge/pull/60) landed at `89dee3a`. The inspector now reports a generated reader referencing a writer-only child in the same context. The [JSON transport checks](tests/json-contracts/README.md) use populated and omitted fields, strict input and exact bytes. [dotnet/runtime #139979](https://github.com/dotnet/runtime/issues/139979) isolates the declaration-order failure in a stock console project. Keep the explicit shared contract or separate read and write contexts until verified on a replacement SDK.

The 25 pinned upstream cases in #48 now cover authority handling. The [protected workflow](experiments/documents/transport.md) exercises mixed pressure, cancellation and recovery on both body transports. The [lifecycle measurements](experiments/lifecycle/README.md) support keeping eager origin resolution. Keep pooling and deferred reads out of the default path.

For #25, the SDK now offers [opt-in binary transfer](docs/decisions/0012-body-transport.md). The [size sweep](experiments/size-sweep/README.md) favors direct transfer on the largest bodies and Base64 on tiny replies. Repeat the boundary checks on the target host before changing defaults. Private Sites passed the binary boundary checks. The independent direct Workers run (#1) used the default Base64 transport. No hosted comparison justifies changing the default.

## First application case study

The [protected document workflow](experiments/documents/README.md) for #46 combines the verifier, conditional storage, multipart form parsing and an injected HTTP client in one application. The same API assembly passes on Kestrel and both local workerd modes. Two accounts remain isolated during cancellation. Saved tickets and a winning revision survive a full restart. An old ticket fails after logout. Keep the independent Worker and private Sites binding checks open. A separate [private MCP observation](experiments/documents/case-study.md) measures first use and repeat calls with a fictional document. It cannot certify persistence.

## Provider investigations

- [Worker-only stored cookies](experiments/stored-cookies/README.md) combine AddCookie and a bound ITicketStore on Node-compatible workerd. A retained ticket fails after logout and a distinct storage grant per deployment lets the authority block stale processes. Test keys and local rollout only.
- [ASP.NET Core session](experiments/session/README.md) keeps Microsoft’s session middleware and serialization in a bounded Node-compatible experiment. A shared versioned store provides conditional renewal, conflict detection and restart continuity. Unsupported trimming and disposable keys prevent a support claim.
- [Ticket authority](experiments/bound-auth/README.md) compares native Data Protection with both local Worker approaches. Plain workerd can verify a session through an explicit service binding while ASP.NET Core keeps authorization. Saved cookies fail after logout across peers. Hosted trust, custody and rotation remain open.
- [Shared state](experiments/shared-state/README.md) and its [managed caller](experiments/bound-state/README.md) exercise a SQLite-backed Durable Object, concurrent updates, expiration, shared quotas, credential rollover and recovery across local processes. #45 still needs a deployed binding and protected provisioning.
- [Cloudflare inventory](docs/cloudflare-inventory.md) records 19 capability families and their disqualifying cases, including Workers Cache. The [first provider comparison](experiments/delegation/README.md) found different empty gzip behavior and workload-dependent allocation costs.
- [Upstream compatibility harness](experiments/upstream/README.md) runs 13 fallback routing, ten host matching and two MVC authorization cases on Microsoft’s original test hosts, Kestrel and both local workerd modes. The forbidden-message case exposed a 500 during OnStarting. The adapter now buffers that callback write without restarting the response. Four host cases exposed a URL parser rejection before routing. The adapter now preserves the matching literal dotted decimal authority and port. Wrong status and missing body controls require 37 deliberate failures.
- [Microsoft implementation review](docs/microsoft-js.md) traces the loader, timers, cancellation and borrowed buffers to pinned source. Keep private dependencies isolated and ask upstream for the two smallest missing hooks.

## Product goal

An application author should be able to keep endpoint registration, middleware, dependency injection, DTOs and business logic together. A launcher selects Kestrel or the Fetch adapter. The [experimental SDK](sdk/README.md) turns `dotnet publish -c Release -p:PublishProfile=Cloudflare` into a local packaging step from the Worker launcher. The solution still uses separate entry points. Package release and provider deployment are separate decisions.

The first useful workload is a small JSON API with an asynchronous dependency, bounded input and a scoped service. An optional provider interface can expose bindings to code that needs them. Keep provider types out of ordinary endpoint signatures. A later demonstration could use a Blazor client with shared C# contracts. A production workload needs an explicit compatibility and resource budget first.

## Independent research tracks

These two [experimental hosting decisions](docs/decisions/0013-experimental-hosting.md) have no release date. Keep the ordinary HTTP qualification path and #47 investigation order intact.

| Research milestone | Local evidence | Open gates |
| --- | --- | --- |
| [A · Mono AOT and Worker performance](https://github.com/Gabsch/EdgeBridge/milestone/6) | [Loader, parity and JavaScript comparisons](https://github.com/Gabsch/EdgeBridge/pull/83) show 0.582 ms guarded AOT greeting p50 versus 0.114 ms raw JS. | #74 build provenance and mixed modes, #75 equivalent workloads, #76 resource economics. |
| [B · Blazor Interactive Server](https://github.com/Gabsch/EdgeBridge/milestone/7) | [Razor, SignalR and Playwright](https://github.com/Gabsch/EdgeBridge/pull/84) reached server events and selective resume across local process replacement. | #77 SSR, #78 connection ownership, #79 circuits, #80 WebSockets, #81 addressable hosts and #82 recovery. |

## Reference point

The [initial prototype](https://github.com/Gabsch/EdgeBridge/tree/082ba076320aa86a3bdb67602df9c0da5ee0cc5e) is the immutable v0.0.1 feasibility reference. It is identified by its full commit, without creating a release tag. The original `runtime/`, `controls/` and `evidence/` trees remain available for reproducing the first experiment. Never relabel a later run as that original hosted result.

The original evidence includes one owner-observed Sites request and 512 local workerd burst requests. The latter used short scheduler waits. Neither run tested an ASP.NET Core continuation reading an outstanding host stream under contention. See the [product brief](docs/EdgeBridge-brief.md), [experiment protocol](docs/experiments.md) and [runtime decision](docs/decisions/0001-fetch-host.md).

## Initial v0.1 findings

The [Kestrel and workerd run](docs/results/first-parity.json) compared eight HTTP cases. The [isolation fixture](tests/isolation/README.md) separately exposed a failure that the parity corpus could not detect. A request can have the correct managed scope even when its continuation runs inside another invocation. A queued read passed under the same scheduling conditions. That result applies to the fixture only.

The [owner scheduler](docs/decisions/0002-request-ownership.md) extends the experiment to the actual launcher. The sample now advances each request through synchronous managed exports. Local tests check two service operations, identical inputs, faults and TCP resets. Additional binding types, work outside the synchronization context, and the cost of polling still need independent evidence. The [inventory experiment](docs/decisions/0005-portable-inventory.md) adds real client disconnects on Kestrel, workerd and a private Site.

The [new loader](docs/decisions/0003-loader-and-startup.md) uses the Worker module registry and one local import to consume precompiled Mono. The sample checks SDK inputs before packaging, shares managed startup and retries one transient preflight failure. A private [ChatGPT Sites run](docs/results/http-v1.json) matched the shared application on 18 HTTP cases, including empty POSTs, binary data and JSON orders. The [extended corpus](docs/results/portability.json) compares 25 cases including asynchronous inventory and records separate cancellation trials. The [direct Workers run](evidence/qualification/README.md) covered the two Lab challenges and five Orders calls. It did not repeat the full parity corpus.

## Milestones and exit criteria

| Target | Issues | Evidence required to advance |
| --- | --- | --- |
| v0.0.1 · Feasibility | Baseline | Completed. Mono and an ASP.NET Core route ran through a custom server. The owner observed the integrated deployment on a private ChatGPT Site. |
| [v0.1 · Runtime foundation](https://github.com/Gabsch/EdgeBridge/milestone/1) | [#4](https://github.com/Gabsch/EdgeBridge/issues/4), [#2](https://github.com/Gabsch/EdgeBridge/issues/2), [#1](https://github.com/Gabsch/EdgeBridge/issues/1) | Demonstrate request ownership with real host I/O, failure, cancellation, recovery and no leaked work. Validate toolchain changes before packaging. Reproduce independently on direct Workers and retain a second Sites challenge. |
| [v0.2 · HTTP compatibility](https://github.com/Gabsch/EdgeBridge/milestone/2) | [#3](https://github.com/Gabsch/EdgeBridge/issues/3) | Specify bounded request and response bytes, raw targets, headers, cookies, status, cancellation, response callbacks and exception cleanup. Reject unsupported features explicitly. |
| [v0.3 · Application portability](https://github.com/Gabsch/EdgeBridge/milestone/3) | [#5](https://github.com/Gabsch/EdgeBridge/issues/5) | Use the same application assembly in both launchers. Compare status, media type, headers, body and lifecycle. Extend the initial local corpus with JSON bodies and cancellation. Publish a machine-readable compatibility matrix with documented gaps and a hosted comparison. |
| [v0.4 · Developer experience](https://github.com/Gabsch/EdgeBridge/milestone/4) | [#8](https://github.com/Gabsch/EdgeBridge/issues/8) | Build a versioned server adapter, provider integration, MSBuild targets, publish profile and minimal template. Validate a fresh consumer restore, dependency diagnostics and SDK upgrades. Review notices before distributing binaries. |
| [v0.5 · Public preview](https://github.com/Gabsch/EdgeBridge/milestone/5) | [#6](https://github.com/Gabsch/EdgeBridge/issues/6), [#15](https://github.com/Gabsch/EdgeBridge/issues/15) through [#21](https://github.com/Gabsch/EdgeBridge/issues/21), [#23](https://github.com/Gabsch/EdgeBridge/issues/23) | Record the baseline, verify the hosting boundary with a clean consumer, qualify the scheduler, resolve or explicitly bound timer behavior ([#35](https://github.com/Gabsch/EdgeBridge/issues/35)) and complete the release checks below. |

## Hosting qualification and preview gates

The [first comparison](benchmarks/README.md) closed [#6](https://github.com/Gabsch/EdgeBridge/issues/6) with a decision to continue local trials. It compared JavaScript, direct Mono and the SDK template on one JSON route in local workerd. The separate Sites observation used an earlier build. Repeat the baseline after each change. A lower median alone cannot establish equivalence.

### 1. Hosting boundary on main

[#27](https://github.com/Gabsch/EdgeBridge/pull/27) closed [#15](https://github.com/Gabsch/EdgeBridge/issues/15) through [#21](https://github.com/Gabsch/EdgeBridge/issues/21). The [hosting decision](docs/decisions/0006-hosting-boundary.md) records the guarantees verified on Kestrel, both local workerd modes and selected service-binding calls. It includes the case where a Connection directive would have removed Content-Encoding while leaving compressed bytes in the body. The adapter rejects that contradictory response. The last hosted results predate these changes.

| Area | Acceptance |
| --- | --- |
| [#15](https://github.com/Gabsch/EdgeBridge/issues/15) Encoded responses | One decode recovers the original data for dynamic gzip and precompressed assets. Preserve negotiation and variation. |
| [#16](https://github.com/Gabsch/EdgeBridge/issues/16) Request size | Endpoint limits and buffering apply to async reads. Rejected JSON never reaches the handler. Keep the outer admission cap. |
| [#17](https://github.com/Gabsch/EdgeBridge/issues/17) Aborts | Discard pending headers and bytes. Drain the affected owner, finish callbacks and dispose the scope exactly once. |
| [#18](https://github.com/Gabsch/EdgeBridge/issues/18) Trimmed JSON | Standard problem and validation responses preserve status, media type and bytes. |
| [#19](https://github.com/Gabsch/EdgeBridge/issues/19) Host filtering | Enforce explicit AllowedHosts before the application runs. Document what the Worker sees. |
| [#20](https://github.com/Gabsch/EdgeBridge/issues/20) Writer reservations | Handle large valid JSON within a separate finite reservation budget. Reject excess committed bytes without partial output. |
| [#21](https://github.com/Gabsch/EdgeBridge/issues/21) Headers and lengths | Keep budgets at each boundary, validate lengths, preserve cookies and filter connection-specific fields. |

### 2. Measure changes independently

- [#36](https://github.com/Gabsch/EdgeBridge/pull/36) evaluates guarded dispatch for [#23](https://github.com/Gabsch/EdgeBridge/issues/23). An immediate first turn can issue canceled work. The guarded version reaches the first tick sooner and speeds up the greeting. It slowed the median asynchronous order in two repeated runs. Keep it opt-in and retain the premature-I/O control, bounded yields and cancellation tests.
- [#37](https://github.com/Gabsch/EdgeBridge/pull/37) evaluates native Base64 for [#24](https://github.com/Gabsch/EdgeBridge/issues/24). Large responses benefited locally. Tiny responses and cold assembly loading showed little consistent latency change. Preserve canonical decoding, both byte limits and a fallback. Use this baseline for direct byte transfer ([#25](https://github.com/Gabsch/EdgeBridge/issues/25)) and separate phase costs ([#26](https://github.com/Gabsch/EdgeBridge/issues/26)).
- The [direct transfer and first-read comparison](experiments/transport/README.md) for #25 and #33 tests synthetic bodies in both local Worker modes. Base64 remains the default. The opt-in binary path preserves eager admission and owns its buffers. Compare rejection, cancellation, overlap and pressure independently before considering deferred reads. Require evidence on the intended host before changing admission or framing assumptions.
- [PR #63](https://github.com/Gabsch/EdgeBridge/pull/63) isolates eleven lifecycle stages for #26. Lazy origin resolution avoids a scope for raw terminal middleware. It saves no managed bytes for Results.Ok and adds allocations on the service binding path. Keep eager resolution and avoid pooling.
- [#22](https://github.com/Gabsch/EdgeBridge/issues/22) tracks explicit provider capabilities. Require configuration and evidence of equivalent behavior before relying on an edge service. Preserve application middleware by default.

### 3. Establish what an ordinary application can rely on

The [local experiments](experiments/hosting/README.md) use the same application assembly in each pair of launchers. They distinguish known failures from tested capabilities. Treat timeout correctness and resource limits as release criteria even when the peak throughput looks attractive.

| Order | Work | Evidence needed |
| --- | --- | --- |
| Local checks pass | [#35](https://github.com/Gabsch/EdgeBridge/issues/35) Managed timers | Preserve the disposed-timer regression, overlap, cancellation and cleanup in CI. Recheck on hosted targets and when upgrading Mono. |
| Local checks pass | [#29](https://github.com/Gabsch/EdgeBridge/issues/29) HttpClient | The selected factory clients use one service binding. Verify the deployment can provide it. The default browser transport still fails under overlap. |
| Local checks pass | [#28](https://github.com/Gabsch/EdgeBridge/issues/28) Aggregate admission | [PR #62](https://github.com/Gabsch/EdgeBridge/pull/62) combines authenticated uploads, outbound cancellation and a full bulk reservation. It corrects two trailing UTF-8 reservation failures. The 16 MiB budget remains provisional until measured on the intended host. |
| Local checks pass | [#30](https://github.com/Gabsch/EdgeBridge/issues/30) Configuration | [Inventory and controls](experiments/configuration/README.md) compare normal and empty builders. Explicit assets and public text bindings work in the test. A production secret provider and live configuration reload remain outside the SDK. |
| Default unsupported, opt-in experiment passed locally | [#31](https://github.com/Gabsch/EdgeBridge/issues/31) State and cookies | [Independent hosts](experiments/state/README.md) show that the pinned framework Data Protection provider cannot initialize AES on this Worker build. The [test encryptor](experiments/cookies/README.md) passed bidirectional Kestrel and workerd tests with Node compatibility and both hosts opted in. A [separate verifier](experiments/authority/README.md) qualifies native Data Protection and protected ticket storage locally. Production key management and hosted qualification remain open. |
| Local checks pass | [#32](https://github.com/Gabsch/EdgeBridge/issues/32) Inbound bodies | [Regressions](experiments/hosting/README.md#verify-decompression-multipart-binding-and-rewind) cover expanded JSON, full multipart size, rewind, cleanup, disconnect and recovery. Confirm target storage and memory limits before accepting uploads. |
| Explore | [#33](https://github.com/Gabsch/EdgeBridge/issues/33) On-demand reads | The [first-read trial](experiments/transport/README.md) saves work on early exits. Keep it experimental until accepted requests, rewind, cancellation and ownership have been qualified independently. |
| Local checks pass | [#34](https://github.com/Gabsch/EdgeBridge/issues/34) Compatibility report | The [opt-in report](tools/compatibility/README.md) reads managed DLLs, published Worker images, SDK and trim logs and scoped probe evidence. The [SDK switch](sdk/README.md#inspect-the-published-worker) checks the final bundle without changing deployed bytes. The analyzer [located the measured serializer](tools/compatibility/case-study.md) in both consumer builds. The [JSON transport fixture](tests/json-contracts/README.md) checks missing reader metadata, strict input and exact response bytes on Kestrel and both local Worker modes. Verify provider behavior on each deployment independently. |

### 4. Decide whether to distribute

The independent direct Workers reproduction in [#1](https://github.com/Gabsch/EdgeBridge/issues/1) is complete. Still require a clean consumer outside the sample, a fresh hosted parity check and a measured resource budget for the target deployment. Record compatibility flags, unsupported HTTP features, notices, provenance and an upgrade policy. Keep deployment credentials out of CI. Version tags, public packages and a live demo each need a separate decision.

## Decisions after the first experiments

- If restoring the original host context requires a request-owned queue, measure contention and cancellation before promoting it into the runtime. Never silently reroute a stream into a different request.
- If a supported Mono hook can replace generated-loader changes or the internal background executor, test it behind the existing fixtures. Keep a minimal upstream reproduction and document the expected contract. Do not fork Mono to establish feasibility.
- If a provider rejects the bundle, keep the same application test and isolate the cause with the Mono-only control. Capture actual provider diagnostics before making a plan or cost claim.
- Defer broad promotion until the shared application is demonstrably portable and the unsupported features are easy to find. Publishing NuGet packages, version tags or a live public demo is a separate release decision.

## Development workflow

Use short-lived branches and reviewable pull requests against `main`. Link the relevant issue, include a failing control when appropriate, and identify which tests used Kestrel, workerd, a dry run or a live deployment. Keep the original application evidence intact. [Contributing](CONTRIBUTING.md) explains how to run the checks.
