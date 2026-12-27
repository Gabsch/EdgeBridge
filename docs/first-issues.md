# Issue guide

The [roadmap](../ROADMAP.md) orders these issues by risk. Begin with #4. See [Contributing](../CONTRIBUTING.md) for test and reporting conventions.

### [#1](https://github.com/Gabsch/EdgeBridge/issues/1) Reproduce the hosted result independently

The first owner-observed challenge is in `evidence/hosted-verification.json`. Run a second synthetic input with `/verify`, keep a redacted response and check the assembly ID against the deployment input. Rebuild on an independent machine and repeat on a direct Cloudflare Worker. Track the two providers separately. Record compatibility flags and any runtime changes. A deployment receipt alone only proves publication.

### [#2](https://github.com/Gabsch/EdgeBridge/issues/2) Make runtime startup diagnosable

Move the loader transformation into a versioned build task. Validate original resource hashes, names, expected transform count and supported SDK versions. Replace minified JS matching with a documented hook if one becomes available. Reject unknown inputs with an actionable diagnostic. Check the exact entry assembly virtual path, including a case where only a longer name with the same prefix exists. The shared sample checks inputs before packaging. The original lab still checks them after execution in the foundation suite. Move that check earlier as part of the SDK work. Add tests for an absent assembly, a mismatched runtime pack and a rejected first initialization. Avoid caching a rejected startup promise indefinitely. Preserve Microsoft and third-party notices when distributing generated output.

### [#3](https://github.com/Gabsch/EdgeBridge/issues/3) Replace the test transport

Define a small request/response contract that preserves method, URL, raw target, path base, query, repeated headers, body bytes, cancellation and response state. Replace the current pipe-delimited string. Supply accurate body detection, lifecycle and status handling. Implement OnStarting and OnCompleted ordering, correct disposal on exceptions and multiple Set-Cookie fields. Bound buffering and reject oversize requests before reading the whole body.

### [#4](https://github.com/Gabsch/EdgeBridge/issues/4) Prove async request ownership

Create deterministic tests with barriers so request A suspends, request B completes and A resumes. Include genuine host I/O, cancellation of A while B succeeds and cancellation during startup. Check for cross-request state, delayed failure and pending handles. Compare the internal scheduling call with a supported runtime integration. Do not equate timer progress with a successful database or network request.

### [#5](https://github.com/Gabsch/EdgeBridge/issues/5) Demonstrate portability

Use a shared endpoint assembly and two minimal launchers. Maintain one request corpus and compare Kestrel to workerd and then to a deployed Worker. Publish a machine-readable compatibility matrix. Begin with JSON, no-body status codes, async middleware, scope IDs, routing failures, error middleware, content types and cancellation. Document the minimal startup differences.

### [#6](https://github.com/Gabsch/EdgeBridge/issues/6) Measure and release independently

Define a small stateless workload and a direct JavaScript baseline. Report raw size, provider startup time, first and subsequent requests, CPU and peak memory under overlapping load, with versions and measurement conditions. Rebuild on a clean machine. Check provenance, redistribution notices and upgrade behavior before tagging a preview. State which HTTP features and runtime versions have passed the compatibility suite.

### [#8](https://github.com/Gabsch/EdgeBridge/issues/8) Build a developer-facing SDK

Package the server, runtime and provider integration around a documented MSBuild publish profile. Test clean installation and upgrades from a local feed. Preserve upstream notices and keep artifact generation separate from deployment.
