# Shared state and binding credentials across Worker processes

**Local qualification for [#45](https://github.com/Gabsch/EdgeBridge/issues/45).** Two independent workerd processes can share versioned state and one fixed-window quota through a service binding. The fixture has a single storage authority on loopback. Keep the synthetic forwarding endpoints, disposable credentials and plaintext transport confined to this test.

## Reproduce

From the repository root with the [pinned development tools](../../README.md#run-all-development-checks) installed, run

```bash
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
node experiments/shared-state/verify.mjs
node experiments/shared-state/verify.mjs --wait-window
```

The second command additionally waits a full 30-second quota window. The [saved run](local.jsonl) used Linux x64, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12 and compatibility date 2026-01-01. The [managed caller](../bound-state/) exercises the same gateway from the SDK's named HttpClient. No deployment or cloud credentials are required.

## Authorization and storage

1. Each process has its own front Worker. Its only storage interface is an HTTP_ORIGIN [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/) to a [gateway](gateway.mjs). The gateway checks the authority, selects the tenant and credential from bindings and reconstructs an allowlisted request. It rejects inbound Authorization and X-State-Tenant headers and drops cookies and forwarded headers. The gateway has a single outbound service pointed at the test authority's loopback listener. It never follows redirects.
2. The [authority](authority.mjs) verifies a configured per-tenant bearer grant before routing to a [named Durable Object](https://developers.cloudflare.com/durable-objects/api/namespace/). Binding credentials authorize all test state and quota operations for that tenant. The host must authorize the user and choose each key. Caller-selected quota identities would allow quota evasion. Do not expose this service as an unauthenticated public API.
3. Each tenant has its own [SQLite-backed object](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). One process owns the disk directory at a time. Each operation reads the body first and checks the current state and applies its mutation inside a synchronous transaction. No network calls or awaits occur inside it. Clients that race to update a revision must handle a conflict explicitly. The evidence covers one object at a time. There is no cross-tenant transaction or replication test.
4. The [harness](harness.mjs) uses runtime-generated test tokens in mode 0600 workerd configuration files within a disposable directory. It removes each file on startup, suppresses child diagnostics that might reproduce a binding and kills and reaps each child on teardown. The driver checks response headers, bodies and storage files for the exact generated tokens. The saved result contains only fixed labels, counts and outcomes. Actual deployments need protected [secret bindings](https://developers.cloudflare.com/workers/configuration/secrets/), authenticated transport and a rotation procedure. The local process can read its own bindings.

## HTTP contract

The caller uses `https://state.test`. Keys contain 1 to 48 lowercase ASCII letters, digits or hyphens. Responses carry `Cache-Control: no-store`. The two independent key spaces can use the same name.

| Operation | Behavior |
| --- | --- |
| GET /v1/state/{key} | 200 and JSON with `version` and `value`, or 404 for absent or expired. Reads never extend expiration. |
| PUT /v1/state/{key} | Send `application/json` with `{"version":0,"value":"draft","ttlMs":60000}`. Version 0 creates only if absent. Updates must supply the previously observed revision. Success returns 200 with a new positive revision and value. Conflicts return 409. |
| DELETE /v1/state/{key} | Supply a quoted positive revision in If-Match. Returns 204 on deletion, 404 if absent, 409 for a stale revision. |
| POST /v1/refresh/{key} | Empty body, quoted positive revision in If-Match and X-State-TTL-Ms from 1 to 3,600,000. A conditional update resets expiration from now without changing the value or version. Returns 204 for a live match and 409 for a missing, expired or stale record. |
| POST /v1/quota/{key} | Empty body. Five grants per 30-second window, beginning at the first successful call. A grant returns 200 with `remaining`. Exhaustion returns 429. Each call consumes a separate permit. |

PUT accepts at most 4,096 JSON bytes and 1,024 UTF-8 bytes of text with absolute lifetime from 1 to 3,600,000 ms. Invalid fields return 400, an oversized body 413. SQLite AUTOINCREMENT prevents an old revision being reused after deletion or expiration in this store. Versions are opaque to the caller. A new empty store or restoring an older snapshot requires an independent versioning policy. Expiration uses the authority clock. Expired values are removed on access and quota rows reused on the next window. Untouched rows, object size, clock changes, key cardinality and retention require separate production policies.

Invalid credentials return 403. Missing configuration, ambiguous grants or an unreachable authority return 503. A transport failure can leave the outcome of an in-flight write unknown. The gateway never automatically retries writes or grants. A caller can re-read the record to reconcile state. Quotas requiring exactly-once retries would need operation identifiers and deduplication.

## Observations

| Test | Result |
| --- | --- |
| 16 concurrent writes to the same revision from two processes | One commit and 15 conflicts. Both peers read the winner. |
| Expiration and invalidation from the other process | Absent after expiry and deletion. Recreating the key rejected stale updates and deletes. |
| Same keys with two grants for different tenants | Independent contents and permits. A credential for one tenant failed on the other. |
| 20 simultaneous quota requests across peers | Five grants with distinct remaining counts, 15 denials. Still denied after storage restart, granted after window reset. |
| Front process replacement and abrupt authority restart using the same disk | Last acknowledged value survived. During outage, read, write and quota calls returned 503. |
| First credential, overlap with second, removal of first | Second credential denied before rollout. Both read during overlap. First denied reads and writes after removal. Changes took effect on authority restart. |
| Untrusted input and configuration | Missing token or service, invalid token format, unrecognized token, conflicting grants, spoofed headers, malformed writes and excessive sizes rejected. |

The [session experiment](../session/) separately tests conditional refresh, sliding expiration and optimistic updates with ASP.NET Core session middleware. A refresh can race with a write. If the write wins, the stale refresh returns 409. Two readers can renew the same version. The last accepted refresh sets the deadline. The caller must enforce the TTL policy. A general-purpose cache implementation and conflict resolution remain separate concerns. A single authoritative limiter provides stricter coordination than the [earlier per-process limiter](../state/README.md).

Essential writes finish within the request. Abrupt termination deliberately skips graceful cleanup. The probe depends on neither a hosted service shutdown callback nor a deferred cleanup timer. The [lifetime tests](../state/README.md) cover application startup separately. No independent zone failover, managed secret service, live Workers or Sites binding, or recovery of an interrupted write was tested.
