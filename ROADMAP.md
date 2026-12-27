# EdgeBridge roadmap

**Decision, 27 December 2026.** Start v0.1 by testing whether two overlapping ASP.NET Core requests can safely perform host I/O inside one Mono isolate. Keep a portable application as the product test. Maintain a separate path for direct Cloudflare reproduction. All versions below describe scope. Release decisions are separate from planning milestones.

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
| [v0.5 · Public preview](https://github.com/Gabsch/EdgeBridge/milestone/5) | [#6](https://github.com/Gabsch/EdgeBridge/issues/6) | Publish the reproducible benchmark harness, latency distributions, available memory and CPU telemetry, error rates, supported HTTP subset, upgrade policy and release decision. Include an independent reproduction. |

## Preview decision

The [first comparison](benchmarks/README.md) measures the published template against JavaScript and direct Mono on local workerd. Continue source trials. Hold the package preview until the scheduler experiment passes the full ownership and cancellation suite, the direct Workers reproduction in #1 is complete and the intended deployment has a measured resource budget. The separate Sites observation used an earlier build.

## Three parallel workstreams for v0.1

1. **Runtime.** Start with [#4](https://github.com/Gabsch/EdgeBridge/issues/4). Use a barrier to suspend A, let B run, then force a second host operation from a managed continuation. Preserve a failing control. Require per-request evidence for success, origin errors, cancellation, disposal and recovery. Then address concurrent cold starts, unsupported loader revisions and failed initialization in #2.
2. **Hosting.** Build a minimal Fetch server and a shared application early. Keep the compatibility tests small enough to run on every pull request. Expand one HTTP capability at a time through #3 and #5. A passing GET alone is insufficient to promise a general HTTP adapter.
3. **Infrastructure.** Run the original controls, loader checks, ownership fixtures and application comparison in GitHub Actions on Linux x64. Keep deployment credentials out of CI. Rehearse packaging locally, then use an authorized, access-controlled direct Worker for #1. Separate provider acceptance, observed invocations and performance measurements.

## Decisions after the first experiments

- If restoring the original host context requires a request-owned queue, measure contention and cancellation before promoting it into the runtime. Never silently reroute a stream into a different request.
- If a supported Mono hook can replace generated-loader changes or the internal background executor, test it behind the existing fixtures. Keep a minimal upstream reproduction and document the expected contract. Do not fork Mono to establish feasibility.
- If a provider rejects the bundle, keep the same application test and isolate the cause with the Mono-only control. Capture actual provider diagnostics before making a plan or cost claim.
- Defer broad promotion until the shared application is demonstrably portable and the unsupported features are easy to find. Publishing NuGet packages, version tags or a live public demo is a separate release decision.

## Development workflow

Use short-lived branches and reviewable pull requests against `main`. Link the relevant issue, include a failing control when appropriate, and identify which tests used Kestrel, workerd, a dry run or a live deployment. Keep the original application evidence intact. [Contributing](CONTRIBUTING.md) explains how to run the checks.
