# Two lost responses and the last chance to reconcile

Local EdgeBridge experiment for [#47](https://github.com/Gabsch/EdgeBridge/issues/47) and [#45](https://github.com/Gabsch/EdgeBridge/issues/45) · 31 December 2026

**Check for a durable receipt while the operation is still pending.** Two empty 503 responses hid zero, one or two applied effects. With the same one-unit commit and the same readable receipt, this C# state machine reached Done if the host looked up the receipt first. If the host sent the overdue timer to C# first, the state machine entered Review and rejected even a current-revision acknowledgement. Review intentionally stops the automatic path in this build.

## Observations

In each complete run, each row ran once in plain workerd and once with nodejs_compat. Both modes agreed in every row. The counts below are per trial. Each trial had two issue decisions, two empty 503 responses, a whole-process outage during the third alarm deadline, and a fresh workerd process using the same local disk.

| Case | Issue calls received by Tool | Units applied | Receipts stored | Read-only lookup | Final state |
| --- | ---: | ---: | ---: | --- | --- |
| recorded | 2 | 1 | 1 | 200 while Pending | Done |
| late | 2 | 1 | 1 | 200 after entering Review | Review |
| ordinary | 2 | 2 | 0 | 404 | Review |
| dropped | 0 | 0 | 0 | 404 | Review |
| unavailable | 2 | 1 | 1 | 503 | Review |

**A missing receipt gave the same 404 for zero and two effects.** The failed lookup gave 503 with one durable receipt already present. The diagnostic totals came from the driver. The managed decision could see only a validated acknowledgement or a timer. No case issued a third reservation.

1. An initial request starts the Job. Its SQLite-backed Durable Object records a decision from ASP.NET Core over a private local service binding. A stale synthetic approval is rejected. A valid approval schedules the first alarm.
2. On each of the first two alarms, the Job stores the new revision and retry deadline in one transaction before issuing the same operation. The Tool either increments a counter per call or atomically increments and stores a receipt keyed by operation. The gateway checks each hidden reply and substitutes an empty 503. The dropped case fails before contacting the Tool.
3. The Node driver checks both objects, kills and reaps workerd, waits until after the next alarm deadline and launches a fresh process. The third alarm fires before the driver sends a request to the replacement. The Job and Tool activation markers change, and the managed dispatch counter restarts at one.
4. In the recorded case, a read-only receipt lookup succeeds. C# rejects both a stale revision and the wrong operation key without changing the state. The matching acknowledgement produces Finish. Repeating the identical event produces Reject. The late case commits Reconcile first. Its subsequent acknowledgement uses the correct new revision and the same receipt. C# rejects it twice because the phase is already Review.
5. The host submits one synthetic timer after each terminal decision. C# returns Wait. Each final read confirms revision 5, no scheduled alarm, and unchanged Tool counts. All five SDK pending counters are zero on every measured managed dispatch.

## Scope of the evidence

[The first trace](results.json) contains 10 trials, 30 real alarm callbacks, 20 simulated gateway failures and 80 managed decisions. These include explicit refusal controls. Each process restart began 350 to 355 ms after the stored deadline. The overdue callback entered 136 to 363 ms after the driver requested process launch. These timings describe one machine and include process startup. All callbacks reported isRetry false and retryCount zero. Application code explicitly set the next alarm. No failed-alarm redelivery was tested.

A [second complete run](repeat.json) reproduced all non-timing fields. In total the two runs exercised 20 process restarts across overdue alarms, 60 alarm callbacks and 160 managed decisions. The two runs share the same local platform and build.

The same [C# source](Program.cs), assembly ID and 13 Worker module digests as the earlier local alarm experiment were used throughout. The new [host and receiver](roles.mjs) changed the gateway failures, added a read-only lookup and varied event ordering. The host owns the lookup and validates the operation and receipt. The C# decision function expects trusted inputs. The lookup is a local synthetic binding and the proof is a result row owned by the receiver. An external tool needs its own guarantee of authoritative results, stable operation identity and retention for the full reconciliation period.

The retry limit and the rule that Review stops automatic completion belong to this particular application. For an operation that needs a human decision, keep Review terminal until a separately authorized transition. For an operation that should finish automatically after a delayed lookup, introduce an explicit managed reconciliation phase with a deadline. Persist that policy before issuing work. Do not recover by blindly replaying another side effect.

No model calls, remote account, production identity, live approvals, hosted Cloudflare, ChatGPT Sites, replication, CPU billing, or distributed transaction were involved. The driver deliberately waits for settled writes before terminating the process. This experiment does not cover every crash point or establish an exactly-once delivery guarantee.

## Replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

The offline verifier checks source hashes, module digest identity, the assembly ID, the sequence and content of decisions, clocks, alarms, process replacement markers and SDK counters. It cannot authenticate the original process. Use Node 24.24.0 from this directory.

```bash
node verify.mjs
node --test verify.test.mjs
```

For a fresh local execution set WORKERD to the native Linux x64 executable in @cloudflare/workerd-linux-64 1.20261217.1. The [driver](run.mjs) copies the published fixture to a temporary directory, validates module bytes against the manifest and launches loopback listeners with ambient outbound fetch blocked. A fresh run takes approximately 75 seconds on the original machine. Slow hosts can miss observation windows. Preserve those results as inconclusive.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs ../fixtures/alarm > fresh.json
node verify.mjs fresh.json
```

The [build script](build.sh) runs from a clean [EdgeBridge checkout](https://github.com/Gabsch/EdgeBridge/tree/d72ad421059ff41e83bc316c015381cfd292b53d). Provide a new output directory, SDK 10.0.405, Mono 10.0.16 and the project's cached offline packages. The archived Worker used EdgeBridge 0.4.0-alpha.2 and compatibility date 2026-01-01. A rebuilt assembly can have a different identifier. Supplying a trace path checks consistency within that run. The default saved-data check also enforces the prior published fixture identity.
