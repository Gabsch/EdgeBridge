# A deleted job's alarm can wake its replacement

**Local workerd 2026-12-17 · SQLite Durable Objects · 31 December 2026**

On EdgeBridge's 2026-01-01 baseline, `deleteAll()` cleared both the SQL row and key-value token but left the alarm armed. In a separate case we populated the same object with generation 2 after deletion. We never set another alarm. The original alarm fired, and its handler read generation 2. Both outcomes survived killing and restarting workerd before the due time.

## Controls

Each cell counts callbacks in two trials, one with the original process and one after a forced restart. A fresh directory held five independent objects per trial. Each object received one alarm and two pieces of generation-1 state. All dates used `new_module_registry` and `enable_request_signal`. The table lists only the extra flag.

| Date and extra flag | Keep all | Cancel alarm only | Delete all data | Cancel then delete all | Delete all then write generation 2 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026-01-01 | 2 | 0 | 2 | 0 | 2 |
| 2026-01-01 with `delete_all_deletes_alarm` | 2 | 0 | 0 | 0 | 0 |
| 2026-02-23 | 2 | 0 | 2 | 0 | 2 |
| 2026-02-24 | 2 | 0 | 0 | 0 | 0 |
| 2026-02-24 with `delete_all_preserves_alarm` | 2 | 0 | 2 | 0 | 2 |

This isolates the [compatibility switch](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#durable-object-deleteall-deletes-alarms) at a constant date in both directions. The 22 callbacks included 10 intentional controls, 6 after deletion with empty state and 6 after replacement. Each callback persisted only diagnostics, with zero observed retries. The positive controls and immediate readback of `getAlarm()` complement the finite observation window.

## Practical choice

For this baseline, cancel pending alarms explicitly before clearing data. Treat each alarm as an invitation to reread the current job. Check that the operation is still authorized, pending and due before dispatch. Include the generation in the tool's idempotency key and keep receipts for the agreed reconciliation window. A replacement should establish its own schedule. Recheck state before committing a result from an earlier asynchronous operation.

This exercise did not cover deletion during an executing callback, revocation of a tool already in flight, a crash between the two cleanup calls, hosted storage, replication, backup retention or billing. It used a JS storage fixture with no managed work or tool effects. The earlier C# alarm test is independent. A callback for a different generation does not establish that the real application would execute a tool.

## Reproduce

From this directory, using Node 24.24.0, check the archived [record](results.json) and negative tests offline.

```bash
node check.mjs
node --test check.test.mjs
```

For a new local execution use an absolute path to the native Linux x64 executable from `@cloudflare/workerd-linux-64` 1.20261217.1. The driver binds only to loopback, blocks ambient outbound fetch, and removes the temporary databases.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs > fresh.json
node check.mjs fresh.json
```

The driver sets the deadline 1.4 seconds ahead, checks state before and after each operation, and waits until about 900 ms past the deadline to inspect. Every recorded callback preceded the first inspection request. All five final alarms must be absent in each trial. A late restart or delayed callback on a busy machine makes the observation inconclusive. The checker verifies source digests and record consistency. It cannot authenticate the original process.
