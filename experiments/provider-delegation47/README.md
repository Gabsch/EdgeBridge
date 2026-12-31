# EdgeBridge #47 | C# makes the decision. Who carries the bytes?

31 December 2026 · Synthetic research results · [Issue #47](https://github.com/Gabsch/EdgeBridge/issues/47) · [Baseline source](https://github.com/Gabsch/EdgeBridge/tree/d72ad421059ff41e83bc316c015381cfd292b53d)

**When must bytes cross the managed boundary?** In local workerd a Worker could return an approved opaque object without a .NET round trip for its body. The consumer still ran on every request. On hosted Workers a separate C# policy recovered an operation after a lost reply and two object replacements. The shipping SDK, ASP.NET Core defaults and Base64 v1 protocol are unchanged.

Run `node experiments/provider-delegation47/verify.mjs` from the repository root with Node 24.24.0 to check the saved evidence offline. See [local rebuilds](REPRODUCE.md) for running the synthetic workloads again.

| Decision | Evidence | Current recommendation |
| --- | --- | --- |
| C# needs the payload | Four warm contiguous hosted pairs used 23.1% less median app CPU with the larger reader. Six fragmented pairs showed no consistent win. | Keep the 32 KiB final-window reader experimental. |
| C# can authorize a fixed object by identity | Worker buffering won 64 of 64 local pairs against the stock path. | Qualify bounded buffering on hosted Workers next. |
| A tool may have committed despite a 503 | The hosted receiver recovered its transactional receipt after replacement. | Keep the logical key stable and require a receiver-side recovery contract. |
| A job name can be reused | An earlier alarm woke generation 2 under the pinned compatibility date. | Cancel explicitly and validate current state at every wake. |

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

## When C# can approve an export without inspecting it

The largest gain came from a narrower application contract. The same ASP.NET Core Worker handled every request and selected one fixed, versioned 256 KiB object under a synthetic policy. In the managed paths, a named HttpClient read the whole object and C# wrote it back. In the alternative the application returned a private permit for precisely that object. The Worker then validated metadata, gathered the bounded result to EOF and returned it. The payload avoided both trips across the managed boundary and the managed request scope ended earlier.

| Local workerd, plain mode, first run | Stock | 32 KiB reader | Worker buffer | Direct stream |
| --- | ---: | ---: | ---: | ---: |
| Contiguous, warm median | 336.75 ms | 84.44 ms | **11.11 ms** | 8.50 ms |
| 1 KiB writes, warm median | 1,210.02 ms | 1,250.57 ms | **19.03 ms** | 15.96 ms |
| Late source failure | Empty 502 | Empty 502 | **Empty 502** | 200, then broken after 257 bytes |

Across two repetitions and two local runtime modes, the ratios of stock to Worker-buffered median completion times were **30.30× to 34.57×** for contiguous bodies and **63.57× to 69.18×** for fragmented bodies. The buffer won all 64 matched comparisons against stock and 63 of 64 against the larger reader. Each median contains eight timed responses. The external Node driver timed through the final byte and verified the body separately. Total workerd process CPU also fell. These are local results with a synthetic producer. Hosted elapsed time, memory, client behavior and spend remain open.

All four direct-stream source failures exposed the partial success. Retain the buffered response where a client must receive a clean error. Keep managed ownership if the app inspects, transforms or audits delivery of content. An immutable object must be trusted independently of the source's size or version claim. The permit test uses no real authentication.

In a separate pressure test, three reads holding 257-byte prefixes occupied a 768 KiB staging budget. All 12 excess permits received 503 before staging allocation or producer contact. Explicit socket resets triggered cancellation. Ordinary request destruction left the work waiting until its deadline in the observed local runs. All 60 reserved arrays left the staging ledger. The budget excludes responses after handoff and memory retained by the transport or allocator.

## Which other changes earned their keep?

* **Preserve the named .NET client.** With the larger reader, local contiguous median elapsed times were 88.11 ms over a service binding, 88.02 ms for RPC Response and 88.25 ms for RPC ReadableStream. The reader won 36 of 36 contiguous pairs across those transports and 15 of 36 fragmented pairs. On the pinned date, RPC needed enable_abortsignal_rpc at the sending app. Sixteen unsupported sends failed before producer entry. All 24 supported cancellation and recovery groups passed in C#, even though JavaScript observed different pre-header outcomes.
* **Verify the destination separately.** A deliberately pinned provider passed eight local byte checks while targeting the wrong provider four times. Per-dispatch selection chose correctly on all 22 requests, including four cancellations. The graph used fixed synthetic bindings. A live binding-only edit or real credential change remains untested.
* **Keep state with the component that owns the effect.** In local recovery tests two outwardly identical 503s concealed zero, one or two effects. In 40 trials a revised C# policy allowed one bounded reconciliation lookup and never made a third issue attempt. Sixteen operations finished. The other 24 stopped for review. The operation receipt correlates a trusted answer. It cannot independently establish which attempt committed.
* **Validate a decision again at the write.** A further local SQLite host exercised 12 overlapping pairs of real managed dispatches. Every stale update affected zero rows. Receipt-first and timer-first both finished, and a simulated operator decision committed first remained terminal. Four previously valid completion decisions reached the SQL check 101 to 109 ms after expiry. Each wrote zero rows, then C# re-evaluated the receipt and stopped for review. All 20 terminal snapshots survived restart. The timer inputs here were explicit. Expiry during durable flush and a crash before re-evaluation remain open.

## Next decision

Run a separate private export comparison with the same four policies, include slow clients and producer faults, and measure retained response memory, external latency, app and origin CPU, and provider cost. Keep cache, client range behavior and credentials outside the first synthetic comparison. Require the actual application's delivery and authorization contract before adopting an opt-in path. Retain the managed default.

Keep [#47](https://github.com/Gabsch/EdgeBridge/issues/47) open. The 19-family inventory distinguishes direct Workers, local workerd and ChatGPT Sites. The latter was not exercised. Revisit [Microsoft runtime APIs](https://github.com/Gabsch/EdgeBridge/issues/49) and [upstream parity](https://github.com/Gabsch/EdgeBridge/issues/48) before considering [a new wire format](https://github.com/Gabsch/EdgeBridge/issues/73).

## Replay the evidence

The following commands run from this directory. The offline checks cover both local captures and the redacted hosted evidence. No account or network is required.

```bash
node verify.mjs
node hosted/compare.mjs
node relay/check.mjs
node relay/check.mjs relay/repeat.json
```

| Directory | Experiment |
| --- | --- |
| [hosted](hosted/README.md) | Private CPU trials, durable wake trial, independent expiry probes, all planned step positions and selected observer fields |
| [bursts](bursts/README.md) | Local same-build controls, both route orders and producer shapes |
| [relay](relay/README.md) | C# approval, full managed read, host buffering and direct forwarding |
| [admission](admission/README.md) | Bounded staging, resets, ordinary closes, deadlines and re-use |
| [rpc](rpc/README.md) | HTTP, RPC Response and RPC ReadableStream behind one HttpClient |
| [rotation](rotation/README.md) | Changing providers while reusing managed services |
| [wake](wake/README.md) | Original C# decisions after a lost reply and two object replacements |
| [expiry](expiry/README.md) | Compatibility date, flags, deletion and reuse, with and without process restart |
| [recovery](recovery/README.md) | Ambiguity after two apparently identical errors, including overdue timers |
| [reconcile](reconcile/README.md) | New local C# policy for bounded lookup and late acknowledgement |
| [races](races/README.md) | Concurrent SDK dispatches, stale decisions and a receipt expiring between evaluation and the SQL write |

The [inventory](inventory.md) lists all 19 families, prerequisites and retest conditions. The [provider notes](provider.md) preserve the earlier CPU question and link to provider documentation. The local packages use the same EdgeBridge 0.4.0-alpha.2 SDK, .NET SDK 10.0.405 and Mono 10.0.16. Rehearsals use Linux x64 and an external workerd 2026-12-17 binary. Consult the subproject guides for fresh runs and any additional requirements. Keep fresh data separate. Timing-sensitive tests can change under contention.

| Recorded build | Modules | Uncompressed module bytes | Used on Cloudflare here |
| --- | ---: | ---: | --- |
| ReaderCheck | 15 | 10,187,218 | Yes |
| AlarmWake | 13 | 8,531,635 | Yes |
| RelayCheck | 15 | 10,186,529 | No |
| ReceiptWake | 13 | 8,537,793 | No |

These sizes exclude adapters, transport compression and runtime memory. The [build references](builds/) record names, byte counts and digests. The compiled runtimes are omitted. The offline checks compare recorded identities and fixture sources. They cannot authenticate the original process, recover a provider bill or independently inspect the original binaries.

The test identifiers, approval inputs and providers are synthetic. All tests are isolated experiments. The ordinary ASP.NET Core contract remains necessary where middleware must see request or response content. The [provider decision](../../docs/decisions/0011-providers.md) and [repository inventory](../../docs/cloudflare-inventory.md) explain the framework and upstream work still required.
