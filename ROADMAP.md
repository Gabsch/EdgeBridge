# EdgeBridge roadmap

**28 December 2026.** The experimental SDK and first benchmark are in place. The next step is to make the SDK respect application policy across the Fetch boundary. Keep the existing scheduler while its faster variants undergo cancellation tests. Continue source trials and hold the public package preview.

## Product goal

An application author should be able to keep endpoint registration, middleware, dependency injection, DTOs and business logic together. A launcher selects Kestrel or the Fetch adapter. The [experimental SDK](sdk/README.md) turns `dotnet publish -c Release -p:PublishProfile=Cloudflare` into a local packaging step from the Worker launcher. The solution still uses separate entry points. Package release and provider deployment are separate decisions.

The first useful workload is a small JSON API with an asynchronous dependency, bounded input and a scoped service. An optional provider interface can expose bindings to code that needs them. Keep provider types out of ordinary endpoint signatures. A later demonstration could use a Blazor client with shared C# contracts. A production workload needs an explicit compatibility and resource budget first.

## Reference point

The [initial prototype](https://github.com/Gabsch/EdgeBridge/tree/082ba076320aa86a3bdb67602df9c0da5ee0cc5e) is the immutable v0.0.1 feasibility reference. It is identified by its full commit, without creating a release tag. The original `runtime/`, `controls/` and `evidence/` trees remain available for reproducing the first experiment. Never relabel a later run as that original hosted result.

The original evidence includes one owner-observed Sites request and 512 local workerd burst requests. The latter used short scheduler waits. Neither run tested an ASP.NET Core continuation reading an outstanding host stream under contention. See the [product brief](docs/EdgeBridge-brief.md), [experiment protocol](docs/experiments.md) and [runtime decision](docs/decisions/0001-fetch-host.md).

## Initial v0.1 findings

The [Kestrel and workerd run](docs/results/first-parity.json) compared eight HTTP cases. The [isolation fixture](tests/isolation/README.md) separately exposed a failure that the parity corpus could not detect. A request can have the correct managed scope even when its continuation runs inside another invocation. A queued read passed under the same scheduling conditions. That result applies to the fixture only.

The [owner scheduler](docs/decisions/0002-request-ownership.md) extends the experiment to the actual launcher. The sample now advances each request through synchronous managed exports. Local tests check two service operations, identical inputs, faults and TCP resets. Additional binding types, work outside the synchronization context, and the cost of polling still need independent evidence. The [inventory experiment](docs/decisions/0005-portable-inventory.md) adds real client disconnects on Kestrel, workerd and a private Site.

The [new loader](docs/decisions/0003-loader-and-startup.md) uses the Worker module registry and one local import to consume precompiled Mono. The sample checks SDK inputs before packaging, shares managed startup and retries one transient preflight failure. A private [ChatGPT Sites run](docs/results/http-v1.json) matched the shared application on 18 HTTP cases, including empty POSTs, binary data and JSON orders. The [extended corpus](docs/results/portability.json) compares 25 cases including asynchronous inventory and records separate cancellation trials. The independent direct Workers deployment remains open.

## Milestones and exit criteria

| Target | Issues | Evidence required to advance |
| --- | --- | --- |
| v0.0.1 · Feasibility | Baseline | Completed. Mono and an ASP.NET Core route ran through a custom server. The owner observed the integrated deployment on a private ChatGPT Site. |
| [v0.1 · Runtime foundation](https://github.com/Gabsch/EdgeBridge/milestone/1) | [#4](https://github.com/Gabsch/EdgeBridge/issues/4), [#2](https://github.com/Gabsch/EdgeBridge/issues/2), [#1](https://github.com/Gabsch/EdgeBridge/issues/1) | Demonstrate request ownership with real host I/O, failure, cancellation, recovery and no leaked work. Validate toolchain changes before packaging. Reproduce independently on direct Workers and retain a second Sites challenge. |
| [v0.2 · HTTP compatibility](https://github.com/Gabsch/EdgeBridge/milestone/2) | [#3](https://github.com/Gabsch/EdgeBridge/issues/3) | Specify bounded request and response bytes, raw targets, headers, cookies, status, cancellation, response callbacks and exception cleanup. Reject unsupported features explicitly. |
| [v0.3 · Application portability](https://github.com/Gabsch/EdgeBridge/milestone/3) | [#5](https://github.com/Gabsch/EdgeBridge/issues/5) | Use the same application assembly in both launchers. Compare status, media type, headers, body and lifecycle. Extend the initial local corpus with JSON bodies and cancellation. Publish a machine-readable compatibility matrix with documented gaps and a hosted comparison. |
| [v0.4 · Developer experience](https://github.com/Gabsch/EdgeBridge/milestone/4) | [#8](https://github.com/Gabsch/EdgeBridge/issues/8) | Build a versioned server adapter, provider integration, MSBuild targets, publish profile and minimal template. Validate a fresh consumer restore, dependency diagnostics and SDK upgrades. Review notices before distributing binaries. |
| [v0.5 · Public preview](https://github.com/Gabsch/EdgeBridge/milestone/5) | [#6](https://github.com/Gabsch/EdgeBridge/issues/6), [#15](https://github.com/Gabsch/EdgeBridge/issues/15) through [#21](https://github.com/Gabsch/EdgeBridge/issues/21), [#23](https://github.com/Gabsch/EdgeBridge/issues/23) | Record the baseline, verify the hosting boundary with a clean consumer, qualify the scheduler and complete the release checks below. |

## Path to the v0.5 preview

The [first comparison](benchmarks/README.md) closed [#6](https://github.com/Gabsch/EdgeBridge/issues/6) with a decision to continue local trials. It compared JavaScript, direct Mono and the SDK template on one JSON route in local workerd. The separate Sites observation used an earlier build. Repeat the baseline after each change. A lower median alone cannot establish equivalence.

### 1. Make the hosting boundary explicit

Use the same application assembly through both SDK launchers. Test real HTTP on Kestrel and both workerd modes. Add a service-binding check when the caller can see metadata hidden by HTTP delivery. Let ASP.NET Core implement application semantics and let the provider handle transport where it offers the same guarantees.

| Area | Acceptance |
| --- | --- |
| [#15](https://github.com/Gabsch/EdgeBridge/issues/15) Encoded responses | One decode recovers the original data for dynamic gzip and precompressed assets. Preserve negotiation and variation. |
| [#16](https://github.com/Gabsch/EdgeBridge/issues/16) Request size | Endpoint limits and buffering apply to async reads. Rejected JSON never reaches the handler. Keep the outer admission cap. |
| [#17](https://github.com/Gabsch/EdgeBridge/issues/17) Aborts | Discard pending headers and bytes. Drain the affected owner, finish callbacks and dispose the scope exactly once. |
| [#18](https://github.com/Gabsch/EdgeBridge/issues/18) Trimmed JSON | Standard problem and validation responses preserve status, media type and bytes. |
| [#19](https://github.com/Gabsch/EdgeBridge/issues/19) Host filtering | Enforce explicit AllowedHosts before the application runs. Document what the Worker sees. |
| [#20](https://github.com/Gabsch/EdgeBridge/issues/20) Writer reservations | Handle large valid JSON within a separate finite reservation budget. Reject excess committed bytes without partial output. |
| [#21](https://github.com/Gabsch/EdgeBridge/issues/21) Headers and lengths | Keep budgets at each boundary, validate lengths, preserve cookies and filter connection-specific fields. |

### 2. Qualify changes before optimizing

- **Preview requirement.** [#23](https://github.com/Gabsch/EdgeBridge/issues/23) compares guarded dispatch with the existing scheduler. An immediate first turn can issue a canceled operation. Keep that negative control and test fairness, overlap, failures, deadlines, disconnects, disposal and recovery before changing defaults.
- **Further measurements.** [#24](https://github.com/Gabsch/EdgeBridge/issues/24) evaluates native Base64 conversion and its fallback. [#25](https://github.com/Gabsch/EdgeBridge/issues/25) compares direct byte transfer against that baseline. [#26](https://github.com/Gabsch/EdgeBridge/issues/26) separates setup, routing, serialization, origin resolution and completion costs. Use small and document-sized synthetic payloads and publish distributions, CPU and memory where measurable.
- **Provider policy.** [#22](https://github.com/Gabsch/EdgeBridge/issues/22) tracks deployment and route capabilities. Require an explicit policy and evidence of equivalent behavior before relying on an edge service. Preserve application middleware by default.

### 3. Decide whether to distribute

Require the independent direct Workers reproduction in [#1](https://github.com/Gabsch/EdgeBridge/issues/1), a clean consumer outside the sample, a fresh hosted parity check and a measured resource budget for the target deployment. Record compatibility flags, unsupported HTTP features, notices, provenance and an upgrade policy. Keep deployment credentials out of CI. Version tags, public packages and a live demo each need a separate decision.

## Decisions after the first experiments

- If restoring the original host context requires a request-owned queue, measure contention and cancellation before promoting it into the runtime. Never silently reroute a stream into a different request.
- If a supported Mono hook can replace generated-loader changes or the internal background executor, test it behind the existing fixtures. Keep a minimal upstream reproduction and document the expected contract. Do not fork Mono to establish feasibility.
- If a provider rejects the bundle, keep the same application test and isolate the cause with the Mono-only control. Capture actual provider diagnostics before making a plan or cost claim.
- Defer broad promotion until the shared application is demonstrably portable and the unsupported features are easy to find. Publishing NuGet packages, version tags or a live public demo is a separate release decision.

## Development workflow

Use short-lived branches and reviewable pull requests against `main`. Link the relevant issue, include a failing control when appropriate, and identify which tests used Kestrel, workerd, a dry run or a live deployment. Keep the original application evidence intact. [Contributing](CONTRIBUTING.md) explains how to run the checks.
