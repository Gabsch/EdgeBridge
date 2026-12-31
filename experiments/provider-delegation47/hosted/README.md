# Private Cloudflare trial | 31 December 2026

## Shorter nested calls and the CPU question

A scheduled Worker drove six separate waves on private service bindings. Three waves entered the application once and called its named Reader entrypoint eight times through ctx.exports. The other three made eight independent service calls apiece. All **48 of 48 steps** passed, including 12 identity checks and 36 bodies of 262,144 bytes. Every body produced one matching dependency event. Cloudflare reported 48 successful child app events plus three successful outer control events. No child in these six waves reported exceededCpu.

The previous [#72](https://github.com/Gabsch/EdgeBridge/issues/72) nested wave had nine failed calls, including five explicit CPU outcomes. The mixed nested workload here reproduced the first seven inputs through the first failing call, including policy order and salts. The very same stock fragmented step that failed at 147 ms CPU now succeeded at **113 ms CPU**. The mixed wave began at managed dispatch 17 instead of 1. Its identity step took 4 ms of app CPU versus the previous 1,554 ms. The current schedule was shorter and this was a fresh deployment. Startup is a useful variable to isolate next. No numeric cutoff or single cause follows.

### What the app events measured

Times in the table are medians in milliseconds for stock and candidate, in that order. The same 4 KiB C# buffer, assembly, SDK and Base64 v1 protocol were used throughout. An eligible pair required a complete wave and both policies already exercised on that one JS instance. Both calls needed matching successful app records for these app metrics. Two ordinary waves changed instance during warm-up, excluding their first timed pairs. Each route had three possible pairs per shape.

| Route and shape | Warm pairs | Provider app wall | Provider app CPU | Wall wins |
| --- | ---: | ---: | ---: | ---: |
| Nested contiguous | 3 | 142 / 64 | 66 / 51 | 3 |
| Ordinary contiguous | 1 | 87 / 73 | 80 / 55 | 1 |
| Nested 1 KiB writes | 3 | 540 / 552 | 109 / 119 | 0 |
| Ordinary 1 KiB writes | 3 | 620 / 613 | 117 / 122 | 3 |

Across the four eligible contiguous pairs, median app wall fell from **137.5 to 68.5 ms** and CPU from **67 to 51.5 ms**. The ratio of wall medians is 2.01×. This pools three nested pairs and one ordinary pair, so the route rows matter. The earlier 2.71× used the ordinary caller's elapsed clock in a different trial. The two ratios cannot be combined. In this trial, one nested caller measured 27 ms while its child reported 63 ms of wall time. These clocks answer different questions.

The larger reader cut contiguous binding blocks from 64 to 8 with all 64 nonempty managed reads intact. With 1 KiB writes both policies took 256 binding blocks and 256 managed reads. The candidate won three of six app wall comparisons and used more CPU in four of six. Keep the candidate opt-in. A matching length alone cannot predict chunking.

The local process control covered 192 dispatches with 144 valid bodies. For six same-size bodies per wave, median whole-process CPU was 325 ms contiguous and 885 ms fragmented, including the producer. This supports a fragmentation cost in that graph. It cannot explain the earlier hosted enforcement event.

## C# recovered the operation after the acknowledgement went missing

In the hosted state trial, an ASP.NET Core Worker made the decisions. A Job Durable Object stored state and the next alarm. A second Durable Object owned the synthetic reservation and receipt in one SQLite transaction. We used the original AlarmWake assembly for this run. The later reconciliation and concurrency variants below ran locally.

| Hosted sequence | Evidence |
| --- | --- |
| New operation | C# asked for approval, rejected a stale synthetic approval and scheduled the valid one. |
| First alarm | C# issued the operation. The receiver committed one effect and one receipt. A test gateway consumed that success and deliberately returned a 503 to the Job. |
| Before the retry | The caller saw pending revision 3 and one recorded charge. It forced replacement of both objects. The initial observation ended with 14,583 ms left before the next alarm. |
| Second alarm | Job and Tool both ran on activation 2. C# issued the same operation key. The receiver replayed receipt 1. C# chose Finish. |
| Inspection | Both objects were on activation 3. The state was Done at revision 5, with two receiver calls, one effect, one receipt and no pending alarm. |

The operation used six managed decisions. Their dispatch counters were 1 through 6. The alarm handlers arrived 1 and 46 ms after their respective due times. Both reported retryCount zero. This was an application-scheduled second attempt following an ambiguous result. The test did not require a failed-alarm redelivery. The final decision's precommit sample was 22,834 ms after the start. Two aborted replacement requests were intentional. The separate C# Worker did not have to restart. This test establishes replacement of the two stateful objects only.

For an autonomous agent, persist the next wake and the operation key before attempting the action. Recheck the revision and deadline when committing the result. The destination must support recovery of the original receipt or an equivalent reconciliation contract. An external email, transfer or API call cannot inherit exactly-once behavior from a separate local database.

### A stale alarm woke the next generation

Two independent hosted probe objects received one alarm and a generation marker each. With compatibility date 2026-01-01, deleting all data left the first alarm armed. After the same name was populated again, the old alarm read generation 2. Explicitly canceling the other alarm before deleting its data prevented the wake. Neither probe could invoke the reservation tool.

The local date-and-flag matrix covered 50 cases, including process restart. The default switched on 24 February 2026. A [compatibility flag](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#durable-object-deleteall-deletes-alarms) moved the outcome in both directions. Keep explicit alarm cancellation on the pinned build. Independently validate generation, authorization, pending state and due time on each wake. Deleting a record cannot recall an already running action.

## How this run separates the costs

The trial used a single scheduled caller with private binding ingress. All scripts used 2026-01-01 with new_module_registry and enable_request_signal. The effective CPU limit and total cost remain unknown. See the [earlier CPU investigation](../provider.md).

| Role | Modules | Work |
| --- | ---: | --- |
| Caller | 4 | Drive six performance waves, begin one state trial and inspect it a minute later. Decline Cron retries. |
| App | 23 | Hold the original 15 ReaderCheck modules and eight fixture modules. Serve an ordinary HTTP binding or call the named Reader entrypoint. |
| Dependency | 4 | Supply a 256 KiB contiguous body or a fixed-length stream in 1 KiB writes. Both policy calls share the payload salt. |
| Roles | 1 | Own the two SQLite object classes, synthetic lost acknowledgement, replacement and generation probes. |
| Brain | 14 | Call the original 13-module AlarmWake consumer through a private Worker using a separate adapter. |

The 46 module digests matched the staged sources and build references. Two independent caller reports agreed for each of the eight phases. The primary observer recorded 119 version-matched events across the five roles. Each caller packet contains a phase number. Within a performance packet, anonymous instance labels start at 1 anew. A marker identifies a JS module instance during that wave only. The marker cannot link two phases. For a given instance we check the Mono start, counters, managed assembly identity where available, result shape, send count, byte validation, reader cleanup, EOF and pending work. A handler-level success never overrides a failed operation inside the packet.

In each wave steps 00 and 07 check identity. Steps 01 and 02 warm both policies. Steps 03 and 04 run stock first. Steps 05 and 06 reverse the order. The mixed wave uses the same workload through the previous trial's first failed step. The [plan](../bursts/binding/schedule.mjs) and [local rehearsal](../bursts/README.md) document the shapes. The scheduled Worker invokes the app eight separate times for the ordinary route. The nested route enters the app once, then calls the named Reader eight times via ctx.exports. Both routes use a separate dependency.

* The elapsed comparison uses only complete waves with both timed calls on the same instance and both policies already exercised there. Warm means both modes have previously returned a valid body on that marker. Elapsed time is measured inside the caller of the individual step. That is the outer app for nested calls and the scheduled Worker for ordinary calls. Compare policies on the same route. Neither clock represents external client elapsed time.
* CPU requires two distinct, unique, successful, untruncated app events with the expected entrypoint and status, no exceptions and a recorded CPU time. Missing values stay missing. A body can be verified even when its app event was absent. Do not mix the CPU and elapsed sample sets. The summary uses ratios of medians. A tie counts as neither a win nor a loss.
* The app and dependency record a common suffix for joining each step. The per-step CSV retains every planned position and the full redacted record also retains diagnostics and control events. Do not sum parent and child timings into a bill. Clock granularity, platform accounting, a small fixed schedule and opaque placement limit generalization. [Deployed clocks](https://developers.cloudflare.com/workers/runtime-apis/performance/) move around I/O.
* The two state packets preserve the reported application state and diagnostic timing fields. Verification of the state machine and the separate deleteAll probes is independent. A missing replacement, unknown outcome or mismatched timing cannot earn a successful verdict. See [the managed policy](../wake/Program.cs) and [the storage host](../wake/roles.mjs).

## Inspect the saved capture

From the parent experiment directory with Node 24.24.0, use the following offline commands.

```bash
node hosted/check.mjs
node hosted/analyze.mjs
node hosted/compare.mjs
node hosted/prior.mjs
node hosted/analyze.mjs --csv
node --test hosted/analyze.test.mjs
```

[Evidence](evidence.json) contains synthetic packets, module digests, anonymized provider event fields and consistency checks. [Step ledger](steps.csv) records the 48 planned positions. The checker recomputes classifications and the ledger and checks that this archived snapshot has not changed. The raw subscriptions, provider identifiers, access details and deployment tooling are excluded. Absolute clocks are rebased, preserving all deltas. Offline checks cannot independently authenticate the provider. Follow the subproject instructions for local runs.

[Earlier nested comparison](prior72.json) is a projection of the #72 archive with app digests and 15 step positions. The check compares all 23 app-module names and confirms three changed wrappers for routing, scheduling and wave control. All 15 SDK modules and the five other fixture modules match. Seven positions including the failure share their shape, salt, policy and purpose. The shorter schedule, managed startup conditions and deployment differ. No comparison assumes identical placement or treats the later success as recovery of an earlier request.
