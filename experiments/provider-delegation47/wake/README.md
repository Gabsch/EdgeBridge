# Two alarms, one reservation, two constructor activations

**Local rehearsal for [#47](https://github.com/Gabsch/EdgeBridge/issues/47) and [#45](https://github.com/Gabsch/EdgeBridge/issues/45)** · 31 December 2026

A real SQLite Durable Object alarm reached the ASP.NET Core Worker over a service binding. After the receiver committed the reservation, a synthetic gateway discarded the first acknowledgement. We replaced both the job object and the receiver. A second alarm recovered the original receipt. Both runtime modes finished the job with two tool calls, one issued unit, one stored receipt and no scheduled work remaining.

## Where the state lives

* [The C# endpoint](Program.cs) receives one typed event and returns one decision. Six managed calls produced Ask, Reject, Schedule, Issue, Issue, Finish in order. The rejection is for an obsolete synthetic approval. The driver supplies no real approval identity.
* [The Job object](roles.mjs) writes the revision and the next alarm together in a storage transaction. It persists the same operation key across attempts. One logical tick is 3.6 seconds. The retry deadline is 18 seconds after the first Issue decision. The test stops scheduling after the second Issue even though the reusable decision function proposes another wake. No third tool attempt is allowed.
* The Tool object owns the counter and receipt. Its SQLite transaction returns an existing receipt on replay. The first call completes successfully before the gateway returns an empty 503 to the Job. A duplicate effect would increase the counter or the number of receipts and fail verification.
* The two constructors allocate monotonically increasing local activation ordinals in their own databases. The first snapshot verifies a committed effect and pending retry before requesting both replacements with `ctx.abort()`. A failed replacement call alone proves nothing. The retry must report higher activation ordinals on **both** objects. The final job and tool snapshots may observe later activations.

## Local observations

The driver called the private fixture twice. `/begin` supplied an initial event and two synthetic approvals, waited for the first alarm, checked both objects and requested replacement. The driver then made no requests until `/inspect` about 30 seconds from the start. The final inspection recorded the original pending alarm state before explicitly clearing any remaining alarms. A handler failure stops the trial and records a diagnostic marker.

| Observation, milliseconds | Plain | Node-compatible |
| --- | ---: | ---: |
| Initial request duration | 6,729 | 6,885 |
| Time remaining before retry when initial request returned | 15,508 | 15,501 |
| Finish decision precommit sample from initial request start | 22,260 | 22,407 |

Both jobs reached revision 5, phase Done, with receipt 1. Both jobs and receivers advanced from activation 1 to 2. In each mode the ASP.NET Core worker reported six successive dispatches, one Mono host start and zero pending work after each call. The same managed instance is unnecessary for recovery.

### Independent alarm probes

Two additional Job objects carry only generation markers. Neither can reach the reservation tool. Each sets a real storage alarm, erases the first generation, then writes generation 2 under the same object name. On compatibility date 2026-01-01 in both local runs, `deleteAll()` alone preserved the alarm and the old wake observed generation 2. Explicit `deleteAlarm()` before `deleteAll()` left no wake. The driver checked both objects after the original deadlines.

The per-generation probe outcomes are checked independently of the managed trial. For a separate capture, call `verify(begin, inspect)` and `verifyProbes(begin, inspect)` from [verify.mjs](verify.mjs) using the raw response objects. The latter can report either a coherently removed alarm or a retained one. The local archive verifier pins the observed baseline behavior. An incomplete report, late callback, missing activation change or inconsistent trace is inconclusive.

## Replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

From this directory, use Node 24.24.0 to check both recorded local results and run the test suite.

```bash
node verify.mjs
node --test verify.test.mjs
```

With the native Linux x64 workerd 1.20261217.1 executable and a locally built alarm fixture, the following commands start two isolated loopback processes. Each uses a temporary copy of the bundled modules and a fresh disk. Ambient outbound traffic is blocked.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs ../fixtures/alarm > fresh.json
node verify.mjs fresh.json --built ../fixtures/alarm
```

The exact prior build used EdgeBridge 0.4.0-alpha.2, SDK 10.0.405 and Mono 10.0.16. The checker pins the 13-module set and assembly ID. A fresh compilation may change those identifiers. The supplied build script expects the pinned EdgeBridge checkout and its offline package cache.

The local archive measures process-local behavior. Actual provider placement, billing, realistic approvals and external side effects require separate evidence. A receipt can atomically guard this effect because the receiver owns both records. External actions require the destination's own idempotency or reconciliation mechanism.
