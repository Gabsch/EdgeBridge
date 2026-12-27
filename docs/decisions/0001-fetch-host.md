# 0001. Keep the application portable across Kestrel and Fetch

**Status** Accepted for experiments on 27 December 2026. Production compatibility remains open.

## Decision

Cloudflare owns the network connection, TLS and Fetch invocation. EdgeBridge adapts a request to an ASP.NET Core feature collection and dispatches it through `IServer` and `IHttpApplication<TContext>`. The developer writes ASP.NET Core endpoints. The JavaScript boundary is responsible for host-specific operations. The experimental .NET runtime is single-threaded Mono WebAssembly from the stock .NET 10 SDK.

| Responsibility | Location | Boundary |
| --- | --- | --- |
| Application | `samples/SharedApi/` | Endpoints, middleware, DTOs and scoped dependencies, shared by both hosts |
| Traditional host | `samples/Kestrel/` | Local loopback server and comparison reference |
| ASP.NET Core adapter | `src/EdgeBridge.AspNetCore/` | Request features, application dispatch, completion and disposal |
| Mono hosting | `src/EdgeBridge.Runtime.Mono/` | Per-isolate startup policy and [request scheduling](0002-request-ownership.md) |
| Provider | `src/EdgeBridge.Cloudflare/`, `samples/Worker/` and `deploy/cloudflare/` | The sample launcher and the separate deployment rehearsal for the original lab |
| SDK | `src/EdgeBridge.Sdk/` | [Validate and package the SDK assets](0003-loader-and-startup.md). The original lab retains its own packer. |

## Why

This keeps the unit of reuse small enough to test. Two launchers can share application code even when their network and process models differ. The comparison checks the same pre-trim application assembly. Trimming and WebCIL packaging change its deployed representation. A Kestrel reference process is useful for tests and absent from the Worker bundle.

## Constraints and failure policy

- A single isolate can share a runtime. Each simultaneous request needs its own context, service scope and owner for host I/O. ASP.NET Core scope identity alone cannot establish that the Worker accepted the I/O in the right invocation.
- A side-effect-free preflight can retry once. After entering runtime creation, a failure retires that startup instance. Further calls fail predictably until the host supplies a fresh isolate. The helper does not force the provider to recycle an isolate. The shared sample includes managed application startup in the same readiness decision.
- Only a deliberately small, bodyless HTTP subset is implemented in the shared sample. The Worker buffers UTF-8 output. It does not emulate arbitrary streaming, sockets, forwarded metadata, full response lifecycle or shutdown.
- The lab relies on loader edits and an internal Mono background executor. The execution loop bound is a diagnostic limit, not a cancellation mechanism. The Worker SDK and server adapter should evolve independently of those workarounds.

## Upstream strategy

Maintain focused reproductions for three points of contact with upstream projects. First, allow the .NET loader to consume a precompiled WebAssembly module. Second, define how the host schedules Mono continuations and preserves request ownership. Third, establish how to select compatible ASP.NET Core assemblies for a WebAssembly target. Isolate each change, show the smallest failing test and document the exact versions. Opening upstream issues or proposing patches is a future decision.

## Revisit when

Revisit the runtime if bounded cancellation and request ownership cannot be demonstrated, when the .NET loader changes, or when a supported hosting hook becomes available. Compare alternatives with the same application and HTTP corpus. Keep the adapter independent of a provider wherever the HTTP behavior is shared.
