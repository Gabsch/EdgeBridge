# ASP.NET Core session on a bound state store

**Local experiment for [#45](https://github.com/Gabsch/EdgeBridge/issues/45).** The pinned SDK can run this small application using ASP.NET Core session middleware in two Node-compatible workerd processes. The trimmer emits IL2026 for AddSession. Microsoft marks session state as unsupported with trimming or Native AOT. The System.Private.Xml IL2104 warning also remains. Keep this a compatibility experiment. Do not deploy the synthetic routes, test ring or local credential configuration.

## What runs

- The [application](Session.cs) uses AddSession, UseSession, HttpContext.Session, LoadAsync, SetString, GetString, Clear and CommitAsync. [Microsoft's DistributedSession](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Middleware/Session/src/DistributedSession.cs) still manages session contents and serialization. SessionMiddleware owns the protected cookie.
- An explicit ISessionStore creates one DistributedSession per request. Its private async IDistributedCache view supports the operations needed here. Synchronous I/O, arbitrary cache operations, large sessions and service-wide cache registration are outside this experiment. A wrapper disallows data access before loading and after commit. A failed operation cannot trigger a second write during middleware cleanup.
- The [Worker launcher](Worker.cs) opts into the [test-only synchronous provider](../cookies/README.md) to protect the cookie on Mono. Storage records are protected separately with a purpose scoped to the session key. Untrusted callers never choose a tenant or service credential. The authority still sees a session identifier in the internal path, timing, revisions and sizes. Suppress sensitive path logging. Different tenants use separate storage objects. This test deliberately shares one test ring across two tenants for the storage isolation check. Use independent application discriminators and protected keys across trust domains.
- The [shared-state service](../shared-state/README.md) uses a versioned record and a conditional renewal. A write advances the revision. A read refreshes the 15-second idle timeout only if its revision is still current and unexpired. Concurrent reads can refresh the same version. A read racing a write can return 409. This is an explicit application conflict policy. No session contents are merged automatically.
- The [native authentication authority](../authority/README.md) is a separate alternative for login. It supplies no local IDataProtector for this middleware. Authentication tickets and draft session state have different lifetimes. Clearing a session writes empty state and keeps the handle. It does not sign out a user.

## Why commit inside the endpoint

[ASP.NET Core's session guidance](https://learn.microsoft.com/aspnet/core/fundamentals/app-state?view=aspnetcore-10.0#common-errors) describes the default handling of errors at the end of a request. The endpoint must observe the result before selecting success. The test deliberately accepts the load and rejects the first write to each key. A second attempt would succeed and be visible on a peer. A rejected creation must emit no session cookie. A failed update must leave the prior value visible. A new explicit request can retry. A lost response after a real commit still has an unknown outcome and requires reconciliation.

## Reproduce

From the repository root with the [repository prerequisites](../../README.md#run-all-development-checks) installed, run

```bash
bash experiments/session/run.sh
bash experiments/session/run.sh --wait-expiry
```

The second command includes the real-time idle window. Each run builds in a fresh offline feed. The test generates disposable keys after publishing and checks attributes with a manual loopback cookie jar. A secure browser, HTTP intermediaries, TLS and production identity are outside this test.

## Local observations

The [saved run](local.jsonl) used Linux x64, SDK 10.0.405, browser-wasm .NET 10.0.16, Node 24.24.0 and workerd 2026-12-17 with V8 16.0.141.12.

| Scenario | Expected observation |
| --- | --- |
| New anonymous read and invalid access order | No cookie on empty read. Early and late mutations refused. |
| Separate Workers | One process reads the other's draft. A different key ring or another storage tenant sees empty state. A second session keeps its own data. |
| Creation and update failures after load | Empty 503, no new cookie, original record unchanged on a peer. An explicit retry succeeds. |
| Simultaneous reads | Six requests across two processes see the same value. |
| Conflicting edits | A test barrier in one Worker holds two requests after load. One commits, one gets 409, another process reads the winner. The lower-level storage test races separate processes. |
| Replacement and storage outage | The draft survives a fresh application process and a storage restart. Unavailable storage returns 503. |
| Clear | 204, then an empty read on a peer. |
| Conditional renewal | Invalid, absent, expired or replaced versions cannot be extended. A successful renewal preserves the revision. |
| Sliding and idle expiration | The draft survives reads at 9 and 18 seconds. After another 16 idle seconds it is absent. |

The fixture permits a single short draft per session. The underlying 1,024-byte value budget includes protection and Base64 overhead. There is no general compatibility claim for synchronous applications, browser-WASM cryptography, other middleware, fault recovery across regions or production secret storage.
