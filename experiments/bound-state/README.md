# ASP.NET Core caller for shared Worker state

The [application](State.cs) uses a named HttpClient. Its only state routes operate on a single synthetic record and one shared quota. The [launcher](run.sh) selects the EdgeBridge handler at publish time. The caller has no storage credential, tenant selector, arbitrary target URL or database binding. The [gateway](../shared-state/README.md) chooses all of them from deployment configuration. These local fixture endpoints have no user authorization. Never deploy them.

Run from the root with the [repository prerequisites](../../README.md#run-all-development-checks).

```bash
node experiments/shared-state/verify.mjs
bash experiments/bound-state/run.sh
```

The second command packages a fresh SDK consumer and starts two independent Worker processes, one with Node compatibility and one without. Both use a service binding. An ambient fetch has only a rejecting service. Secrets are generated after the build and stay in the local gateway and storage configurations.

## Local result

Linux x64, SDK 10.0.405, browser-wasm 10.0.16, workerd 2026-12-17, Node 24.24.0. The independent [storage checks](../shared-state/local.jsonl) cover TTL, deletion, separate tenants and credential changes. The managed test additionally requires all of the following.

- The empty read returns 404. One client creates a record and the other reads it with client-supplied tenant and authorization headers ignored.
- Two PUT requests using the same expected revision yield one 200 and one 409. Both readers then see the winning value and version.
- Eight POST requests receive five grants and three 429 responses in one window across the two processes.
- Removing the backing process causes reads and quota requests to return 503. Reopening its existing database recovers the committed record and rejects an earlier revision. A separate consumer with a wrong gateway credential returns 503 and cannot change the record.

The explicit revision contract can detect lost updates. A generic last-write-wins cache would hide that distinction. Use this evidence only for bounded, in-request operations against one local storage authority. A live deployment still needs user-level authorization, secure transport, protected credentials, capacity and retention policies, and a strategy for failures with unknown commit outcome.
