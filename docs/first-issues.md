# Issue guide

The [roadmap](../ROADMAP.md) orders these issues by risk. See [Contributing](../CONTRIBUTING.md) for test and reporting conventions.

### [#1](https://github.com/Gabsch/EdgeBridge/issues/1) Reproduce the hosted result independently

The first owner-observed challenge is in `evidence/hosted-verification.json`. Run a second synthetic input with `/verify`, keep a redacted response and check the assembly ID against the deployment input. Rebuild on an independent machine and repeat on a direct Cloudflare Worker. Track the two providers separately. Record compatibility flags and any runtime changes. A deployment receipt alone only proves publication.

### [#2](https://github.com/Gabsch/EdgeBridge/issues/2) Make runtime startup diagnosable

The [loader and startup checks](decisions/0003-loader-and-startup.md) cover the pinned SDK, exact input assets, application identity, a single import and concurrent initialization. The foundation suite gates both original builds before running their packer. Keep the stock comparison when evaluating new SDK versions and preserve Microsoft and third-party notices when distributing output. See the [local SDK profile](../sdk/README.md) for MSBuild integration.

### [#3](https://github.com/Gabsch/EdgeBridge/issues/3) Replace the test transport

The [HTTP v1 decision](decisions/0004-bounded-http.md) records the buffered contract, empty POST regression, cancellation, limits, lifecycle, unsupported features and three-host application comparison. Preserve the original feasibility lab when extending the shared adapter.

### [#4](https://github.com/Gabsch/EdgeBridge/issues/4) Prove async request ownership

Create deterministic tests with barriers so request A suspends, request B completes and A resumes. Include genuine host I/O, cancellation of A while B succeeds and cancellation during startup. Check for cross-request state, delayed failure and pending handles. Compare the internal scheduling call with a supported runtime integration. Do not equate timer progress with a successful database or network request.

### [#5](https://github.com/Gabsch/EdgeBridge/issues/5) Demonstrate portability

See the [shared inventory experiment](decisions/0005-portable-inventory.md) and [three-host results](results/portability.json). Use a shared endpoint assembly and two minimal launchers. Maintain one request corpus and compare Kestrel to workerd and then to a deployed Worker. Publish a machine-readable compatibility matrix. Begin with JSON, no-body status codes, async middleware, scope IDs, routing failures, error middleware, content types and cancellation. Document the minimal startup differences.

### [#6](https://github.com/Gabsch/EdgeBridge/issues/6) Measure and release independently

Define a small stateless workload and a direct JavaScript baseline. Report raw size, provider startup time, first and subsequent requests, CPU and peak memory under overlapping load, with versions and measurement conditions. Rebuild on a clean machine. Check provenance, redistribution notices and upgrade behavior before tagging a preview. State which HTTP features and runtime versions have passed the compatibility suite.

### [#8](https://github.com/Gabsch/EdgeBridge/issues/8) Build a developer-facing SDK

See the [Cloudflare publish profile](../sdk/README.md) and [clean consumer tests](../tests/sdk/run.sh). Test clean installation and upgrades from a local feed. Preserve upstream notices and keep artifact generation separate from deployment.
