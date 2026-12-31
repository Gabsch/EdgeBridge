# A receipt can be valid when C# evaluates it and expire before the write

Local EdgeBridge investigation for [#47](https://github.com/Gabsch/EdgeBridge/issues/47) and [#45](https://github.com/Gabsch/EdgeBridge/issues/45) · 31 December 2026

**Check both the persisted revision and the receipt deadline at the write.** Four deliberately delayed Finish decisions reached the SQL check after the cutoff with the correct revision. Each updated zero rows. Asking the unchanged [C# decision function](../reconcile/Program.cs) again with the same acknowledgement and current time produced Stop. All four ended in Review without another issue attempt.

The [previous fixture](../reconcile/README.md) threw if the deadline passed before its write check. This separate [host fixture](job.mjs) turns an expired decision into a controlled re-evaluation. Its SQLite Job stores state in one row and diagnostics in an append-only table. An attempted write and its audit entry share a transaction. No diagnostic operation writes a cached copy of the Job.

## Overlapping decisions

The Node driver sends two independent loopback HTTP requests on separate connections. Each reads revision 4 and calls the real ASP.NET Core Worker through a binding. A [gate](observe.mjs) waits for both requests before letting them enter the unchanged worker adapter. Two results must be ready before either may write. The test selects which attempts its transaction first.

All 12 pairs showed overlapping SDK dispatches. At the first observed completion there were two starts since setup, one finish and one active sibling. At the second completion all five pending counters were clear. These counters establish overlapping request lifetimes. They cannot establish parallel execution of C# instructions.

| First write attempted | Second write at revision 4 | C# on the refreshed state | Persisted result |
| --- | --- | --- | --- |
| Finish from receipt | Timer's Reconcile refused | Wait | Done at revision 5 |
| Reconcile from timer | Receipt's Finish refused | Finish | Done at revision 6 |
| Stop from simulated operator | Receipt's Finish refused | Reject | Review at revision 5 |

Each losing write changed zero rows. The acknowledgement for the second issue kept its original attempt revision, even after the timer advanced the Job. The operator control establishes behavior only when the simulated review decision wins the write.

## Deadline controls

The other two cases have one request each. In the early control a valid Finish committed immediately at revision 5. In the crossing case C# had already returned Finish with more than three seconds left on the test clock. The host then deliberately held the decision until the cutoff passed. At the SQL check it was 101 to 109 ms late across the four runs of this case. The persisted Job still had revision 4. The deadline predicate alone prevented the stale Finish. Re-evaluation returned Stop and the guarded update committed Review at revision 5.

The host samples its clock inside a synchronous SQLite transaction just before executing the conditional update. This tests a delay between managed evaluation and the write check. It leaves open a deadline crossed after that sample, including during durable flush. The fixture uses local elapsed wall time and never estimates provider CPU.

## Evidence and limits

[First trace](results.json) and [repeat](repeat.json) each cover five cases in plain and Node-compatible workerd. Across both runs, 20 trials made 168 managed calls including setup and controls. The 12 overlapping pairs produced 12 rejected stale writes. Four late decisions were refused separately by the cutoff. Each trial ended with exactly one synthetic receiver effect, two receiver calls and one stored receipt. All 20 terminal snapshots survived restart. A duplicate receipt was rejected and a terminal timer returned Wait in each case.

Setup invokes the real managed Ask, Schedule and two Issue decisions at fixed logical ticks. The [existing synthetic receiver](../reconcile/roles.mjs) commits the effect and receipt together and replays the second call. The test withholds the reply from C# until the race. It seeds the Job at the second attempt's due wake and then uses elapsed wall time. Timers here are explicit input signals. This experiment schedules no storage alarms.

After each mode the driver stops the process, opens the same local disk in a fresh process, and checks the full audit, state and receiver counts against the first read. The archive retains the second state, receiver counts and audit length. This tests settled writes on one local SQLite authority. Hosted delivery, simultaneous physical writes, external tool idempotency, operator authentication and crashes between a refused write and the next decision remain open. No shipping SDK or earlier experiment was modified.

## Offline verification and local replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

Use Node 24.24.0 from this directory. The offline checks pin the 13 Worker module digests, the fixture code, typed responses, observed overlap, write counts and terminal controls.

```bash
node verify.mjs
node --test verify.test.mjs
```

For a new execution point WORKERD at the native Linux x64 executable from @cloudflare/workerd-linux-64 1.20261217.1. The [runner](run.mjs) needs a writable copy of this directory for a temporary local disk, uses the [loopback harness](../bursts/server.mjs), and blocks ambient outbound fetch. A different scheduler or too much local contention can miss the intended overlap or timing windows.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs > fresh.json
node verify.mjs fresh.json --built ../fixtures/reconcile
```
