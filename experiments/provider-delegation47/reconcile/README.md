# A bounded C# reconciliation phase

Local EdgeBridge experiment for [#47](https://github.com/Gabsch/EdgeBridge/issues/47) and [#45](https://github.com/Gabsch/EdgeBridge/issues/45) · 31 December 2026

**A matching receipt completed the operation in either commit order. A simulated operator request for review remained terminal.** In the [earlier experiment](../recovery/README.md), the first overdue timer after two uncertain attempts sent the operation straight to Review. The application could finish with a receipt before that timer, but the same receipt afterward could no longer resolve the operation.

This experiment changes the ASP.NET Core consumer and its host fixture. The [C# policy](Program.cs) owns the state transitions. After two issue attempts it enters **Reconciling**, permits at most one read-only receipt lookup, then stops at a fixed deadline. The [host](roles.mjs) commits the new state and alarm transactionally, calls the receiver, and supplies validated signals. The shipping SDK is unchanged.

## Why the commit order stopped mattering

The C# snapshot now carries two revision values with distinct meanings.

* **Revision** guards the next write to the Job. A decision evaluated at revision 4 cannot overwrite revision 5.
* **ProofRevision** identifies the last issued attempt. It stays at 4 while reconciliation advances the Job to revisions 5 and 6. The receipt must name the exact operation, use this attempt revision and contain a positive receipt ID. The host checks the synthetic receiver result before passing it on.

Two C# calls read the same revision-4 snapshot with the same clock sample. One evaluates a matching acknowledgement, the other a timer. The driver deliberately reverses their attempted commit order in the second case. These are deterministic interleavings. The calls are computed sequentially, so the results do not depend on concurrent execution.

| First decision committed | Other write | Fresh decision on the unchanged signal | Outcome |
| --- | --- | --- | --- |
| Finish at revision 5 | Reconcile based on revision 4 refused | Timer returns Wait | Done, one effect |
| Reconcile at revision 5 | Finish based on revision 4 refused | Original acknowledgement returns Finish at revision 6 | Done, one effect |

The timer-first control also rejects an unrelated operation, the previous attempt's revision 3, the Job's newer revision 5 presented as an attempt revision, and a zero receipt. A stale review request is rejected. An accepted operator request moves the Job to Review, where the original acknowledgement and its duplicate are both refused.

## Results

[First trace](results.json) and [independent repeat](repeat.json) used plain workerd and nodejs_compat. Every non-timing field matched between runs. Each row below occurred four times, once per runtime mode in each run. Counts in the table are **per trial**.

| Case | Issue attempts | Receiver calls | Read-only lookup | Effects | Final state |
| --- | ---: | ---: | --- | ---: | --- |
| proof-first | 2 | 2 | None | 1 | Done |
| timer-first | 2 | 2 | None | 1 | Done |
| delayed | 2 | 2 | 200 after replacement before cutoff | 1 | Done |
| overdue | 2 | 2 | Skipped after cutoff | 1 | Review |
| immediate | 1 | 1 | None | 1 | Done |
| human | 2 | 2 | Skipped by operator decision | 1 | Review |
| missing | 2 | 0 | 404 | 0 | Review |
| unavailable | 2 | 2 | 503 | 1 | Review |
| lost | 2 | 2 | 200 whose result was discarded | 1 | Review |
| boundary | 2 | 2 | 200 whose result was discarded | 1 | Review |

Together the runs exercised **40 trials, 144 actual alarm callbacks, 400 managed dispatches and eight process replacements**. All eight stale writes failed their revision check. The policy issued 76 attempts. After eight pre-delivery failures, 68 calls reached the receiver, which committed 36 effects and held 36 receipts. There were 20 read-only lookups. No case issued a third attempt or applied more than one effect. Sixteen operations finished. The other 24 stopped for review, including the deliberate operator, delivery and lookup failures. Every final read showed a cleared alarm and zero outstanding SDK counters on the last managed dispatch.

## Deadline and restart checks

The receiver commits its effect and receipt in one SQLite transaction under a stable operation ID. The fixture withholds the direct response after each send except in the immediate control. A separate local mailbox can deliver the unchanged acknowledgement later. A missed send, an unavailable receipt service and a missing lookup response are distinct cases.

The test uses short intervals. The second issue sets a wake 300 ms later and a cutoff 3,400 ms after that wake. The reconciliation phase schedules a lookup 900 ms after the original wake. It persists the final cutoff alarm before asking the receiver. The deadline never moves. These are test values.

In each replacement trial, the driver kills and reaps workerd after Reconciling is durable. It waits until the lookup is overdue and starts a fresh process against the same disk. Before any inspection request, the restarted service handles the overdue alarm. With time left, C# requests a lookup and completes using the original receipt. When the process starts after the cutoff, C# requests Review immediately and skips the lookup. The launch times use the driver's estimate of the persisted clock origin, accurate to a local status round trip. The decisions use the stored time origin inside the Worker.

In the lost case the timer reaches the cutoff first. In the boundary case the alarm fires at or after the cutoff and the test supplies the original acknowledgement at the exact logical deadline. Both enter Review. A completion computed before the deadline but reaching the host's write check afterward would abort this experiment. That crossing and a crash inside a transaction remain untested.

## Scope and cost

This is a local synthetic consumer with a single operation key, a trusted receiver and a simulated operator. All 144 callbacks reported isRetry false and retryCount zero. Application code set the next alarm explicitly. The evidence does not establish hosted behavior, automatic failed-alarm redelivery, signer or operator identity, multi-region storage, retention beyond a trial or exactly-once effects for arbitrary tools. An external receiver needs a durable operation contract of its own.

A receipt identifies an operation. The trusted receiver echoes the requested attempt revision. Correlation here cannot tell us which attempt actually committed the effect. The two commit-order controls simulate competing decisions sequentially. In particular, diagnostic logging rewrites the record separately and could overwrite a concurrent update. A concurrent implementation should separate diagnostics from authoritative state, protect every state write and exercise a real race through the deadline.

A [separate local host test](../races/README.md) exercises overlapping decisions and expiry before the SQL write check while retaining this exact managed assembly. Its diagnostic rows are separate.

The 13 published module files total 8,537,793 bytes versus 8,531,635 for the earlier consumer, an increase of 6,158 uncompressed bytes. The two changed payloads are assemblies.js and dotnet.js, including the renamed application and generated boot metadata. The other 11 modules match. Each deferred lookup adds a read and a managed decision. Provider CPU, billing and peak memory were not measured.

## Replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

Use Node 24.24.0 from this directory. The offline checks verify the recorded module digests, both traces, revision transitions, order of write attempts, clock bounds, controls and idle counters. They cannot authenticate the original process.

```bash
node verify.mjs
node --test verify.test.mjs
```

For a new local run set WORKERD to the native Linux x64 executable from @cloudflare/workerd-linux-64 1.20261217.1. The [runner](run.mjs) copies the published bundle into a temporary directory, validates the manifest and creates local listeners with ambient outbound fetch blocked. A full pass took about a minute. Timing-sensitive checks can be inconclusive on a busy machine.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs ../fixtures/reconcile > fresh.json
node verify.mjs fresh.json
```

For an optional rebuild use [build.sh](build.sh) from the [pinned checkout](https://github.com/Gabsch/EdgeBridge/tree/d72ad421059ff41e83bc316c015381cfd292b53d) and pass a fresh output directory. Set DOTNET_ROOT and DOTNET_CLI_HOME for SDK 10.0.405 and the three cached offline packages. The recorded build used EdgeBridge 0.4.0-alpha.2, Mono 10.0.16 and compatibility date 2026-01-01. The explicit trace argument permits a new build identifier. The default saved-data check requires the archived build identity.
