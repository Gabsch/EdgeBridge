# Worker-only cookie authentication with shared revocation

**Local qualification for [#43](https://github.com/Gabsch/EdgeBridge/issues/43) and [#45](https://github.com/Gabsch/EdgeBridge/issues/45).** A regular ASP.NET Core cookie handler on Mono can invalidate a retained ticket on another Worker. This version runs entirely on local workerd with Node compatibility. No native .NET server, cloud account or actual deployment is involved. Never deploy this synthetic issuer. It signs in a fixed user without verifying credentials.

## Reproduce

From the repository root with the [pinned tools](../../README.md#run-all-development-checks) installed, run

```bash
bash experiments/stored-cookies/run.sh
```

The consumer uses the unchanged [cookie application](../cookies/Probe.cs). The [launcher](Worker.cs) opts into the [experimental key provider](../cookies/README.md), the existing named HTTP transport and an [ITicketStore](Store.cs) on the [bound Durable Object](../shared-state/README.md). Every Worker has a separate process. The driver creates disposable keys and service credentials after publishing and checks the local storage files for the exact generated credential strings and cookie values. Child diagnostics stay private. The original XML trim warning remains.

## How it works

1. **Sign in.** AddCookie supplies the authentication ticket. Microsoft's TicketSerializer encodes it. A separate Data Protection purpose scoped to a new random handle protects the record. A conditional create must succeed before the handler sends the protected handle in a cookie. The fixture refuses reissuance with a cookie present. Renewal and sliding expiration are disabled.
2. **Verify.** The handler unprotects the handle. The store reads and unprotects the record and checks the authentication scheme. The ASP.NET Core cookie handler checks ticket expiry. ASP.NET Core role policies still decide access. Storage also expires the record, with a TTL derived from the remaining lifetime. No positive result is cached across requests.
3. **Sign out.** The store rereads the protected record and deletes its observed revision. A stale conditional delete cannot remove a newer value. On a confirmed deletion the handler expires the browser cookie. A previously saved cookie then encounters a missing record, including on another Worker. An action authorized before deletion can still finish.
4. **Unavailable storage.** An unavailable authority or a refused service grant returns 503, including during sign-in. No anonymous or key-only fallback is selected. An absent ticket is 401 and an authenticated reader requesting the editor route receives 403. A lost response cannot establish whether a write committed.

## Why old processes need their own grants

A Worker can retain a key after a new revision starts serving requests. Each deployment generation has a distinct grant to the shared store. The driver keeps previous processes alive during cutover and restarts the single storage authority with an explicit grant list. The labels below describe deployment settings, never credential values.

| Phase | Accepted storage grants | Worker keys and outcome |
| --- | --- | --- |
| Original | Original | Two independent Workers share the old key and accept each other's cookies. |
| Overlap | Original, transition | Transition has both keys and issues with the new one. It accepts a retained reader ticket but refuses a logged-out editor. The original generation cannot read a new ticket. Route new tickets only to compatible instances. |
| Retired | Final only | Original and transition still have their local keys. Reads of tickets they could previously verify and attempts to issue new tickets return 503. The final Worker has only the new key and accepts the fresh ticket. An old ticket gets 401. |

Do not reuse the transition grant in the final generation. A still-running transition instance could otherwise keep accepting old tickets. This test withdraws the right to access the store. It cannot erase keys in process memory, invalidate other uses of the same keys, or revoke a decision already made. Actual transit and storage security, issuer controls, trusted secret provisioning, durable key custody, coordinated activation, cache behavior across deployments and emergency key revocation need independent qualification.

## Cost and scope

Each successful sign-in writes one record. Each authenticated request reads one. The tested logout does two reads and one conditional deletion, including middleware authentication. The record budget is 1,024 UTF-8 bytes after protection and Base64 encoding. This small fixture says nothing about typical production claims sizes, chunked cookies or broad key-ring interoperability. The storage authority sees opaque handles, time, size and revisions. Protect logs and retain records only as needed. A general-purpose configuration would also need browser and CSRF policy, reliable revocation storage and protection against rollback.

Unlike the [native authority experiment](../bound-auth/README.md), each Worker here is trusted to issue tickets and has access to the experimental provider. The storage API is authoritative for handle existence. This does not enable default AES on browser-wasm or provide a supported production Data Protection provider. No SDK default changes.

## Local evidence

[Saved run](local.jsonl) on Linux x64, SDK 10.0.405, browser-wasm .NET 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12. All three rollout phases passed, including independent roles, concurrent identities on both original processes, expiry, logout of a copied cookie, storage outage, disk restart and rejection of both retired generations.

For the transition Worker, the listener appeared in 164 ms and the first verified request took another 1,206 ms. Across 24 sequential warm requests, median was 36.07 ms and p95 was 45.09 ms. The already-running store and worker communicate through loopback. These measurements include HTTP transport and assertions on a shared build machine. They do not establish an advantage over the native authority, live cold-start latency, memory headroom or cloud billing.
