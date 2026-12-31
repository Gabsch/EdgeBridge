# A bounded export under pressure

A single invocation starts twelve ASP.NET Core dispatches. Once C# approves a fixed v7 export, the Worker reserves 256 KiB for the gather array before contacting the producer. The budget permits three simultaneous arrays. This fixture puts all three reads on **one application instance by construction**. Each approval finishes before the next dispatch. Host reads overlap while no C# work is pending.

The [adapter](entry.mjs) uses the unchanged 15-module RelayCheck build from the original export comparison. It retains the admission policy and adds a [scenario driver](scenario.mjs) to hold a shared staging ledger within one handler. The [producer](source.mjs) is a separate Worker reached through an HTTP service binding. Two of its responses each wait for a one-byte release on the request body after emitting their first 257 bytes. This uses full-duplex service calls on those two arms. No producer state or coordination is shared across requests. Failure to make progress on this transport leaves the test inconclusive.

## Local observations

Both local configurations returned the same [application record](local.json). The numbers below are per invocation.

| Stage | Pending prefixes | Staging charge | Observation |
| --- | ---: | ---: | --- |
| Full | 3 | 768 KiB | An approved fourth request received 503 before staging allocation or producer contact. Missing approval, an unknown object and a range received 403, 404 and 416. |
| Fault | 2 | 512 KiB | Producer aborted after the prefix. The app returned an empty 502. |
| Refill | 2 | 512 KiB | A replacement consumed the free slot, then handed off a complete response. The driver deliberately deferred reading it. |
| Full again | 3 | 768 KiB | A second stalled request acquired the released slot. |
| Synthetic cancellation | 2 | 512 KiB | The driver aborted an internal Request signal, producing an internal empty 499. |
| Deadline | 1 | 256 KiB | A separate connected control reached the configured 1,100 ms timer and returned an empty 504. |
| Healthy completion | 0 | 0 | The original healthy sibling delivered all 262,144 expected bytes. |
| Recovery | 0 | 0 | A new request completed. The driver then consumed and verified the previously unread refill. |

Six data calls accounted for 1,572,864 cumulative staging bytes. Every charged array left the ledger. All three completed bodies were checked byte for byte. Both aborted producer requests registered an aborted request signal locally. The application packet alone can establish only the local adapter's behavior. A separate producer observation is required to establish propagation.

The stage limit covers only charged gathering arrays. A response can remain outstanding after handoff. A false bodyUsed value only establishes that the driver had not consumed the body. It cannot measure transport buffering, retained memory, process peaks or collection. The internal 499 is a synthetic outcome. No real client lost a connection here. The trial cannot establish how separately arriving requests are placed, global quotas, cold or warm latency, or billing.

## Packet and provider correlation

The application accepts a single GET to /pressure per module instance. A completed scenario returns HTTP 200 and stage 13. Inspect the packet even when the status is successful. A stopped scenario returns 503 when possible, with its last stage and partial evidence. The driver sets a 12-second stop signal. Gather timers are 7 seconds except the deliberate short deadline. Each delayed producer has its own 8.5-second fallback.

Use `verify(packet)` from [verify.mjs](verify.mjs) on the returned application JSON. Case numbers in order from zero are id, healthy, fault, cancel, overflow, denied, unknown, range, identity, refill, deadline and recover. Only six packet fields are present. All entries use nonnegative integers or arrays.

| Field | Ordered values |
| --- | --- |
| stage | Last stage reached |
| rows | Case, C# status, valid permit, charge, allocation, release, used at fetch, calls, locks, unlocks, read pending, bytes gathered, stop reason, stopped during read, adapter status. Stop reasons are 0 for none, 1 for caller signal and 2 for deadline. |
| replies | Case, status, bytes, selected headers validated, payload or assembly validated |
| snapshots | Current, peak, cumulative charge, cumulative release, bytes handed off, owners, pending read prefixes, SDK counters |
| sdk | Mono starts, dispatch starts, finishes, retirements, timeouts, Base64 v1, unexpected C# origin calls, five pending counters |
| unread | Refill unconsumed before and after recovery |

The producer emits one numeric observation prefixed with PRESSURE47= when possible. The array contains reason, bytes supplied, signal aborted and writer closed. Reasons are 1 for immediate response, 2 for completed healthy stream, 3 for intentional fault, 4 for abort observed first, 5 for writer closed first, 6 for producer timeout and 7 for unexpected interruption. The writer can also close because of the producer's own abort. Require the signal flag independently. The [verifier](verify.mjs) exports `producer(path, observation)` for a single hosted observation. Require exactly one per expected path, correlated by the captured producer request path. Missing or ambiguous logs leave the relevant producer claim open.

| Origin request | Expected case |
| --- | --- |
| POST /data/healthy | 2, full body |
| POST /data/fault | 3, 257 bytes |
| GET /data/cancel | 4 or 5, 257 bytes and signal flag set |
| GET /data/refill | 1, full body |
| GET /data/deadline | 4 or 5, 257 bytes and signal flag set |
| GET /data/recover | 1, full body |

The local runtime log contains the six numeric observations without a request-path label. The local checker compares the expected multiset. The two signal observations cannot be distinguished individually from that log alone. The local snapshots and response records distinguish both cases on the app side.

## Replay

Follow the [offline verifier and source rebuild instructions](../README.md#reproduce-the-analysis). The saved captures use the original RelayCheck module hashes and assembly ID. Run the new-build driver for a fresh local build.
