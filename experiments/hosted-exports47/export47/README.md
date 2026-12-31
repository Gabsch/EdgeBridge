# Opaque export comparison on a private service graph

**Local rehearsal for [EdgeBridge #47](https://github.com/Gabsch/EdgeBridge/issues/47).** A private caller invokes an application Worker over an HTTP service binding. The application uses a second binding to reach the synthetic source. Every application request reaches the same [C# ASP.NET Core consumer](Program.cs). A permit applies to just one synthetic, fixed 256 KiB object, revision v7.

## Four policies

* **Stock** uses a named HttpClient. The application validates metadata, reads through its 4 KiB buffer to EOF and emits a complete body.
* **Window** keeps the C# path. The reader requests 32 KiB windows while enough declared length remains. It accepts short reads immediately and switches to the ordinary reader at the tail.
* **Buffer** uses an internal 204 permit from C#. The app Worker fetches one matching object by service binding, checks status, version, declared length and encoding, then gathers the complete result before committing a 200. C# has finished its request scope by then.
* **Direct** uses the same approval and metadata checks, then forwards the stream. Its error contract changes when the producer fails after the headers.

All four policies use the 15-module RelayCheck.Worker build, EdgeBridge 0.4.0-alpha.2, Mono 10.0.16 and the same consumer as the preceding local export experiment. The fixture's only app and source changes are correlation of step IDs and the app instance marker. The private observer consumes the same body a client would receive. It records elapsed times through the last read, then verifies each byte against the known pattern. Responses contain test-only instrumentation to support correlation. The observer retains local marker ordinals instead of the underlying identities. This fixture uses synthetic approval and fixed destinations. It does not implement a general proxy, real identity verification or a deployment policy.

## Schedule and limits

Each [planned wave](binding/plan.mjs) starts and ends with a managed assembly identity check. The scheduled caller accepts its eight slots only, one minute apart, and declines automatic retries. Local rehearsal invokes the shared [collector](binding/wave.mjs) via a loopback driver.

| Phase | Contents between identity checks | App calls | Source calls |
| --- | --- | ---: | ---: |
| 0 and 3 | Contiguous, four warm-ups and two timed rounds of four policies | 14 each | 12 each |
| 1 and 2 | 1 KiB writes, four warm-ups and two timed rounds of four policies | 14 each | 12 each |
| 4 | Missing approval, unknown item and unsupported range | 14 | 0 |
| 5 | Old version, one byte short and one byte over | 14 | 12 |
| 6 | Source unavailable, missing length and paused after 257 bytes | 14 | 12 |
| 7 | Aborted after 257 bytes, then full recovery | 10 | 8 |

A wave uses at most 27 logical invocations counting the caller, app and source separately. Each producer shape rotates all four modes through each timed position exactly once. Every ordered pair of distinct modes appears once as adjacent treatments within a timed round. The ordering controls position effects across the four planned rounds. Exclusions can break that balance.

The [checker](check.mjs) treats each planned position independently. It preserves missing, incomplete and mismatched observations. A failed operation cannot qualify its wave for timing comparisons. A direct 200 followed by 257 valid bytes and interruption is the expected negative control. Its row is verified precisely when that failure was observed. In this trial, an empty reply on a private service binding had no Content-Length header. Selected headers are checked separately from status and content. For a live run compare actual observer events separately. A clean caller packet cannot prove the CPU outcome of all children.

## Local results

Both plain workerd and the app with nodejs_compat passed all eight phases. Each run used one observed app instance, confirmed managed dispatch counters 1 through 108 and recorded 80 source calls at the app adapter. Both returned empty 502s for all three buffering policies on the late source failure. Direct forwarding exposed a 200 and 257 bytes followed by a read error. The subsequent four responses in each run passed full content validation.

Each cell below is the median of four timed transfers in milliseconds. This clock runs in the caller Worker and covers the service call through complete body consumption. It is independent of the earlier external Node clock. Treat the results as controls for the hosted workload.

| Runtime | Producer | Stock | Window | Buffer | Direct |
| --- | --- | ---: | ---: | ---: | ---: |
| Plain | Contiguous | 348.5 | 93.5 | 10 | 8.5 |
| Plain | 1 KiB writes | 1,188.5 | 1,200 | 14 | 14.5 |
| Node compatibility | Contiguous | 363.5 | 91.5 | 10.5 | 11 |
| Node compatibility | 1 KiB writes | 1,301.5 | 1,294.5 | 23.5 | 23.5 |

The candidate removes both managed payload crossings for this application contract. Host ownership remains unsuitable when managed code must inspect, transform or audit delivery of content. The direct fault control rules out a transparent stream substitution wherever a late failure must produce an empty error. Memory retention after a response starts, Internet client timing, remote CPU and billing are outside the local rehearsal.

## Packet format

[The numeric schema](binding/plan.mjs) uses a compact row array. Mode and kind are zero-based indexes into the exported lists. A marker is an ordinal within a wave. Starts and finishes are SDK counters on that observed instance. A first observation can already be warm. The checker reports firstUse when the dispatch counter is one, and prior lists successful warm-up or timed modes previously observed on that marker in the wave. Never correlate marker numbers across waves.

* Time fields are milliseconds relative to the start of the individual service call. Missing readings use -1. Zero is a possible timer observation.
* Trace 1 combines Mono start, transport, zero timeouts and retirements, and five final pending counters all zero. The caller also checks that the diagnostic step ID matches. Separate fields retain starts, finishes, pumps, managed status, source call count, body transfer count, binding reads and the current-thread allocation delta where reported. Pulls and reads count the managed fetch adapter only. Host buffering and forwarding still read source bytes.
* Complete 1 means end-of-stream. Valid 1 means every byte received matched the expected pattern, or the full assembly ID matched on an identity call. Independently validate the byte count and status. Chunks counts chunks received at the caller.
* Content type codes are 0 absent, 1 plain UTF-8 text, 2 application/octet-stream. Cache codes are 0 absent and 1 private, no-store. An unrecognized value is -1. Length is bytes, -1 absent or -2 malformed. Leak 1 records unexpected representation or internal metadata. No payloads, untrusted header values, internal object labels or raw instance IDs enter the packet.

## Replay

Follow the [offline verifier and source rebuild instructions](../README.md#reproduce-the-analysis). The saved captures use the original RelayCheck module hashes and assembly ID. Run the new-build driver for a fresh local build.
