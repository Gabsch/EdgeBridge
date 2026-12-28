# 0007. Keep guarded dispatch experimental

**Decision, 28 December 2026.** Leave the timer-based owner loop enabled by default. The opt-in `createWorker({guardedDispatch: true})` permits one immediate managed tick when no host operation is queued. It then yields a microtask so an already registered promise handler can observe completion. Every retry still takes a host turn, including work enqueued during that first tick. The 16-callback managed budget, admission limits, deadlines, cancellation and ownership rules are unchanged.

## Why keep the wait?

The [negative control](../../benchmarks/timers.py) intentionally runs a disposable unconditional first tick. It must issue exactly one premature upstream call in the cancellation test. The shipping policies must issue zero. Run `python3 -B benchmarks/test_benchmark.py` to check the four policies, including this specific failure.

The [wakeup experiment](../../tests/dispatch/wakeup.test.mjs) models a single owner with an explicit pending bit. It exercises early and duplicate signals, unrelated owners and waking a parked request on cancellation. A managed continuation can post more work without producing any JS I/O. With only host events the second tick never runs until the test injects a signal. A replacement needs a reliable managed notification and bounded yields. Keep the fallback timer.

## What changed in local measurements?

The [greeting comparison](../../benchmarks/results/guarded-hello.json) used one packaged application with disposable changes to the dispatcher before introducing the option. Six rotations, 18 fresh processes and 2,610 validated replies. Warm serial p50 went from 6.943 to 1.356 ms. Eight-request wave p50 went from 13.704 to 9.835 ms. Mean workerd process CPU per warm serial request went from 3,658 to 1,631 microseconds. The checkpoint-only variant measured 4.461 ms serial p50. These figures describe a tiny response with no upstream wait.

The [orders test](../../tests/scheduler-load/run.mjs) exercises both settings on the same Worker through eight sustained lanes. Each order awaits inventory over loopback HTTP. The origin sends partial bytes, then finishes after a short delay. Every process includes a warm request, upstream fault, TCP reset during a partial read with an unaffected sibling, an independent timeout and a successful recovery.

| Local workerd | Policy | Order p50 / p95 / p99, ms | First tick p50, ms | Queue p50 / p95, ms | Ticks p50 | CPU per order, ms |
| --- | --- | --- | --- | --- | --- | --- |
| [Two logical CPUs](../../benchmarks/results/orders-scheduling.json) | Default | 31.72 / 48.17 / 53.73 | 4 | 2 / 5.5 | 6 | 4.57 |
| Two logical CPUs | Guarded | 35.30 / 71.46 / 76.69 | 1 | 3 / 10.5 | 6.5 | 5.23 |
| [Nine logical CPUs](../../benchmarks/results/orders-repeat.json) | Default | 31.07 / 49.47 / 52.02 | 4 | 2 / 5 | 6 | 4.34 |
| Nine logical CPUs | Guarded | 36.49 / 72.78 / 80.15 | 1 | 3 / 11.5 | 6.5 | 5.35 |

Each table row summarizes eight fresh processes across four alternating rounds and both compatibility modes. Values are medians of process statistics. Percentiles use nearest ranks within a process. Queue time measures an enqueued operation waiting for its owner to run it. Workerd's clock advances at I/O turns, so intervals are coarse. CPU uses Linux process ticks. Lane totals in the raw rows show the fastest and slowest of eight lanes. All lanes finished. Across the two runs 4,096 loaded orders returned the expected receipts, 4,288 scopes were created and disposed, and all 32 processes finished with zero active owners, pending operations or managed requests. This is bounded overlap evidence. It does not establish fairness for arbitrary workloads.

An earlier pre-option trial showed mixed results. Host load, CPU affinity and timer resolution affect the tails. The first turn consistently arrived sooner, but queue delay and order latency increased in both repetitions with the final option. There is no basis to promote the guard globally.

## Reproduction and limits

Use the [pinned Linux setup](../../README.md#run-all-development-checks). The greeting run allowed logical CPUs 0 through 3. Both orders runs used the pinned .NET 10.0.405 SDK, Mono 10.0.16, Node 24.24.0 and workerd 2026-12-17 on Linux x86-64. The sample in these runs was built from the hosting changes in #27 with the final dispatcher substituted locally. The raw records identify the exact dispatcher, codec and native module. No hosted deployment was measured.

```bash
python3 -B benchmarks/scheduler.py
SCHEDULER_ROUNDS=4 bash tests/compatibility/run.sh
```

The first command validates and summarizes the saved records. The second runs the existing Kestrel comparison plus fresh orders trials and prints one SCHEDULER_LOAD record per process. CI runs one round with no timing thresholds. The [greeting harness](../../benchmarks/README.md#reproduce-locally) can generate new records on a freshly packaged SDK.

The supported inventory path uses the owner mailbox. Browser HttpClient can bypass it. Cross-owner failures under concurrent responses (#29) and delays that stop firing across requests (#35) remain separate limits. Neither policy establishes general support for outbound HTTP or application timers.
