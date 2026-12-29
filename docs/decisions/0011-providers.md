# 0011. Select providers at the hosting boundary

**Decision, 28 December 2026.** Keep application policy and the application-facing contract in ASP.NET Core. Delegate infrastructure to an explicitly selected host provider when that deployment demonstrates equivalent behavior. Keep the existing behavior by default. A deployment profile describes evidence. It does not configure Cloudflare or change request handling.

## Who owns what

| Layer | Owns | Must preserve |
| --- | --- | --- |
| Application | Endpoint policy, authorization, dependency injection, business rules and explicitly requested middleware | One shared application assembly, testable with Kestrel |
| Microsoft framework | Routing, middleware order, cookies, challenges, lifetime abstractions and serialization | Public extension points and their exact failure semantics |
| EdgeBridge.AspNetCore | Fetch feature translation and response reservations | Request lifetime, disposal, rejection and byte limits |
| EdgeBridge.Runtime.Mono | Managed dispatch, loader and wakeups | One live owner for every host operation and completion |
| EdgeBridge.Cloudflare | Fetch transport, bindings, signals and provider-specific primitives | Trusted configuration, limits, cancellation and ownership in the invoking request |
| EdgeBridge.Sdk | Packaging, pinned runtime validation and optional [publish checks](../../sdk/capabilities.md) | Explicit selection, actionable diagnostics and zero request-path inspection cost |

A provider should implement the smallest public Microsoft abstraction that can carry the guarantee. The Worker launcher owns registration. Keep provider types out of the shared API. An unsupported capability remains unavailable unless the application explicitly chooses another implementation with documented semantics.

## Decide at the deployment boundary

### Cloudflare → Microsoft → EdgeBridge

1. **Cloudflare.** Inventory the configured host first. Which requests can it serve entirely? Which work does it already perform when the application must run? Test delivery, in-Worker operations and state separately. Repeat the review after each change that affects the remaining work.
2. **Microsoft.** For the remaining responsibilities, check existing Microsoft JS, public .NET contracts and upstream behavior. Compare against Kestrel where appropriate. Preserve the shared application and its explicit policies during every pass.
3. **EdgeBridge.** Document the unresolved guarantee or measured cost before adding an adapter. Use the smallest change that passes the same tests. If the earlier layers cover the work, stop.

This is an investigation order. Provider selection remains explicit. The [current program](https://github.com/Gabsch/EdgeBridge/issues/47) records per-deployment evidence and unresolved choices.

### Verify the selected provider

1. Assign policy, mechanism, state scope and the failure response separately. TLS and HTTP framing are already handled by Fetch. A host-supplied identity still needs a verifiable issuer, audience, freshness, trusted ingress and an ASP.NET Core scheme before authorization.
2. Select a provider in the launcher. Bind trusted deployment configuration there. Do not select by caller-supplied headers, a runtime name, the mere existence of a binding or a latency result. Reject missing required guarantees before publishing. Check that the actual binding exists before using it. The report cannot prove runtime wiring.
3. Identify the deployment, combined build and configuration revision, runtime, ingress, method, literal route, feature and policy. Preserve the probe run reference. Every reachable ingress needs its own evidence. A public HTTPS result cannot authorize a service binding, preview route or private gateway.
4. Require the complete behavioral checklist and negative controls. Spoofed forwarding, cache leakage between users, stale invalidation, wrong authority, duplicate compression, cancellation, revocation and quota scope matter more than median latency. Keep security controls on by default. Do not remove developer middleware automatically.
5. Compare passing implementations on the same workload. Alternate order, separate cold starts and steady state, include bytes, CPU, peak memory, tail latency, service calls and cost. Prefer the faster host implementation where the application's guarantees and costs remain acceptable. Keep the fallback explicit and invalidate evidence after a deployment change.

## Lifetime and failure

Use immutable provider configuration per deployment. Resolve request identity on each operation even if a framework handler is pooled. A binding, stream, signal or promise must stay with its owner. Marshal plain bounded values across the WASM boundary. Cancel and discard late results on exit. Shared state must declare consistency, atomicity, tenancy and deletion semantics. An isolate singleton cannot enforce a global limit. A missing credential never permits anonymous access.

## First applications

- The [named HTTP transport](0009-owner-http.md) plugs into the ordinary client factory. The application keeps its delegating handlers. A fixture proves call scheduling only. The actual binding must be exercised separately.
- The [cookie experiment](../../experiments/cookies/README.md) ([#43](https://github.com/Gabsch/EdgeBridge/issues/43)) keeps the framework's authentication handler, ticket, policy and purpose chain. It qualifies a bounded local configuration. Production key storage and revocation remain separate work.
- The [mixed profile](../../tests/providers/mixed.json) illustrates public and service entry points for the same path. Inspect mode reports incomplete evidence. Require mode blocks an unresolved capability. The operator owns the declaration and must retain the actual evidence. A profile is neither a signature nor an authorization boundary.

Keep the provider surface small. Propose a new EdgeBridge abstraction only when the framework lacks an equivalent contract. Record test evidence and the smallest missing upstream API before depending on an internal runtime hook.
