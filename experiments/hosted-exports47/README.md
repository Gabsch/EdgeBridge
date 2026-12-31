# EdgeBridge #47 | C# authorizes the export, the Worker delivers the bytes

[Earlier local experiment in #94](https://github.com/Gabsch/EdgeBridge/pull/94) · [Issue #47](https://github.com/Gabsch/EdgeBridge/issues/47)

**Worker buffering beat stock in 8 of 8 warm comparisons on Cloudflare.** In this private 256 KiB test, the median time to receive a complete object fell by 93.2% with a contiguous source and by 95.7% with 1 KiB writes. The earlier local 30–69× result used an external loopback clock. The hosted comparison uses a private Worker caller. The hosted result is **14.67× and 23.31×** for these two workloads.

## What moved

The same managed assembly ran on every path. C# made the decision for one fixed object and revision. In the buffered path, it returned a private permit and finished its request scope. The Worker then called the fixed source binding, validated the metadata, read exactly 262,144 bytes through EOF and returned the response. The managed fetch adapter saw zero body bytes on this path. The Worker still read and copied the data. A separate caller read every byte and checked it against a known pattern after stopping the clock.

| Source shape | Stock C# | 32 KiB C# window | Worker buffer | Direct stream | Stock ÷ buffer |
| --- | ---: | ---: | ---: | ---: | ---: |
| Contiguous | 220 ms | 84.5 ms | **15 ms** | 13.5 ms | **14.67×** |
| 1 KiB writes | 641 ms | 631 ms | **27.5 ms** | 22 ms | **23.31×** |

Each entry is the median of four timed calls in two scheduled waves per shape. Each round exercised all four policies in a balanced order. All timed calls passed the same-instance warm-up rule and full output checks. These are private caller times through complete response consumption, measured at millisecond resolution. Direct streaming has a different late-failure contract.

| Source shape | Stock times in round order | Buffer times in round order | Buffer wins |
| --- | --- | --- | ---: |
| Contiguous | 220, 220, 217, 221 ms | 14, 18, 12, 16 ms | 4 / 4 |
| 1 KiB writes | 647, 635, 671, 632 ms | 22, 27, 33, 28 ms | 4 / 4 |

For the contiguous source, increasing the requested read size cut the number of managed adapter reads from 64 to 8. For the other source, both managed paths reported exactly 256 reads on each timed call. A larger requested window could still return a short read. Keeping opaque bytes out of the managed path avoided that repeated work in both shapes. This comparison changes the read path, managed response construction and scope lifetime together. It cannot attribute a percentage of the gain to any one of them.

## What Cloudflare recorded separately

| Source shape | Matched pairs | Stock app CPU | Buffer app CPU | Stock app wall | Buffer app wall |
| --- | ---: | ---: | ---: | ---: | ---: |
| Contiguous | 2 / 4 | 77 ms | 3.5 ms | 209.5 ms | 10 ms |
| 1 KiB writes | 2 / 4 | 149.5 ms | 7 ms | 649 ms | 21 ms |

The two caller subscriptions agreed on the results. They observed the same work, so they do not double the sample size. Separate application traces missed one side of the second stock versus buffer comparison in each timing wave. Only the first round in each wave supplied both app events. **That subset is position-biased.** The app CPU and wall figures are descriptive for these four pairs. Missing events count as unknown. These numbers exclude the separate source and caller Workers and cannot establish a billing reduction.

Each of the four timing waves began with a first-dispatch C# assembly identity request. These four requests took 716–988 ms at the caller. The first control wave had another first dispatch at 671 ms. Across all five, the median caller time was 832 ms and the median app CPU was 699 ms. All five are excluded from the warm results. The trial does not measure a cold export or establish how often an application will start a new instance. Warm throughput, simultaneous independent arrivals and latency over a public connection remain open.

## When a successful status is too early

The producer supplied 257 bytes, waited 150 ms, then either completed or aborted. Each variant ran once per policy. The pause-only case isolates the effect of committing headers early.

| Policy | First byte after request | End of complete body | Result if producer aborts |
| --- | ---: | ---: | --- |
| Stock | 346 ms | 346 ms | 502, empty body |
| 32 KiB window | 236 ms | 237 ms | 502, empty body |
| Worker buffer | 161 ms | 161 ms | 502, empty body |
| Direct | 7 ms | 161 ms | 200, 257 bytes, interrupted read |

All four policies returned 403 for missing approval, 404 for an unknown object and 416 for a range request. App counters recorded zero source calls for these 12 decisions. All four returned empty 502 responses for the old revision, declared size one byte below or above the contract, unavailable source and omitted length header. The wrong-size controls declared their actual sizes up front. The separate interruption exercised failure after an initially valid response had begun.

On the failed direct export the caller received 200 after 6 ms, then the read failed at 157 ms. Cloudflare reported an exception for that app event and only 5 ms of app wall time. A status code or app wall time alone would have given the wrong impression. All four policies recovered on their next requests and delivered the complete object. The application events for the other three fault arms finished normally with 502.

## Pressure, cancellation and recovery

A ninth scheduled invocation used a separate instrumented application and producer. Its 12 C# dispatches ran in one application invocation by design. Managed decisions were sequential while the Worker could keep several reads pending. The pressure test shares the compiled C# modules with the timing experiment. It adds admission and cancellation logic in the Worker. Its results cannot be attributed to the timing adapter alone.

| Observation | Result |
| --- | --- |
| Three pending reads | Each had gathered 257 bytes. Each reserved 256 KiB. Together they reached the 768 KiB staging limit. |
| Fourth approved export | 503 before staging allocation or producer contact |
| Injected producer fault | Empty 502, space freed for a replacement |
| Synthetic signal and 1,100 ms deadline | Internal 499 and 504. Two separately identified producer observations recorded the abort signal after 257 bytes. Both provider events were marked canceled. |
| Healthy sibling, replacement and recovery | Three complete 256 KiB bodies verified byte for byte. The replacement remained unread by the driver through recovery. |
| Final accounting | Seven permits, six producer calls, 1,572,864 cumulative staging bytes released, zero outstanding reservations |

A released reservation does not imply the response has been consumed or memory has been reclaimed. The unread replacement demonstrates exactly why. The cap applies to charged staging arrays on one instance. This trial did not measure peak process memory, prove placement of independently arriving requests or exercise a real client disconnect.

## Interpretation

These results support exploring a narrow opt-in API for bounded, opaque exports when C# can finish its work at authorization. Bind the permit to an allowed source, object, version, representation and length. Reserve capacity before fetching, verify the upstream response through EOF, release capacity on every exit and preserve the error contract. Keep the existing managed path for content inspection, transformations and responses that depend on the managed request lifetime. Treat streaming as its own explicit contract for consumers that can handle late failures.

The next hosted comparison should use smaller waves with complete child-event coverage, rotate each policy into the first export of a fresh instance, and measure realistic object sizes. Separately test simultaneous arrivals and memory retained after response handoff. These results establish a useful fast path for this fixture. They do not establish an SDK default, a general C# speedup or a safe deployment-wide memory limit.

## Run record and scope

The private trial used five temporary Workers, private HTTP service bindings and one short-lived schedule. It used the original 15-module RelayCheck build in both application Workers, with 43 deployed module entries verified across the graph. The compatibility date was 2026-01-01. The test used synthetic data, fixed service destinations and a synthetic authorization decision. Public and preview URLs were disabled. No production service, DNS, billing plan or shipping SDK changes were part of the test.

The two observers agreed on all nine packets and timestamps. All eight benchmark waves passed all 108 expected outcomes, including the deliberate partial response, and the ninth passed the separate pressure checks. The recorded event set included 88 of 108 benchmark app calls, 74 of 80 source calls, all six pressure producer events, one pressure app event and all nine scheduled handlers. No missing child event was filled in. The separate offline Node.js and Python calculations agreed on the caller and app medians.

Cloudflare recorded each trigger 25 seconds into its assigned minute. The initial offline parser incorrectly required second zero. The revised parser uses the same minute calculation as the deployed handlers and additionally checks constant offsets across all nine minutes. The redacted capture retains offsets and event delays. This correction did not change any request, pairing, eligibility rule or timing.

All temporary resources were removed after the run.

## Reproduce the analysis

From the repository root, Node.js 24.24.0 and Python 3.10+ are sufficient for offline replay.

```bash
node experiments/hosted-exports47/verify.mjs
```

The [verifier](verify.mjs) checks the source identities, both local controls, saved observations, 100 regression tests and an [independent calculation](hosted/independent.py). It requires no account. Follow [steps](hosted/steps.csv), [waves](hosted/waves.csv), [pair eligibility](hosted/pairs.json), [medians](hosted/metrics.csv) and [pressure checks](hosted/pressure.json) back to the [redacted numeric capture](hosted/evidence.json). The [analyzer](hosted/analyze.mjs) requires a verified wave and a common app marker on which all four policies have already succeeded in the wave. It pairs arms within the same round. App CPU and wall each require one successful matching app event per arm with no exception or truncation. Source CPU requires the corresponding source events. Missing clocks stay missing. A zero denominator yields no ratio. The numerator and denominator are medians over the same pairs. Local and hosted timings are never pooled.

The [managed consumer](export47/Program.cs), [caller and fixture](export47/README.md) and [pressure driver](pressure47/README.md) include all test source. The scheduled [entry](hosted/dispatch.mjs) and the caller, wave and plan files under export47/binding were deployed as siblings. The caller used private bindings to the app and pressure Workers. Each had a private binding to its own synthetic source. Both shared the same 15 compiled module hashes. The pressure test is a separate graph. No replay command deploys anything. Offline verification checks consistency with the archived values. It cannot authenticate the original provider events or verify removal of a remote service.

### Optional new local run

Use Linux x64, .NET SDK 10.0.405, the three Microsoft 10.0.16 packages cached by the repository build, Node 24.24.0 and workerd 2026-12-17 (V8 16.0.141.12). The local harness uses loopback with ambient Worker fetch blocked. Start in a clean checkout after preparing the toolchain as in [CONTRIBUTING](../../CONTRIBUTING.md).

```bash
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
kit=experiments/hosted-exports47
out="$(mktemp -d)"
bash "$kit/export47/build.sh" "$out/relay"
node "$kit/fresh.mjs" "$out/relay" > "$out/observations.json"
```

The [new-build driver](fresh.mjs) checks each module against the fresh manifest. It reads the single GUID heap from this RelayCheck WebCIL layout to determine the assembly identifier independently of the Worker responses. It substitutes that identifier and the new digest set only in disposable copies of both local fixtures, then runs the full local checks in plain and Node-compatible modes. An unfamiliar layout fails closed. Historical and hosted checks keep their original pins. Generated binaries, live operator tools, raw traces, absolute timestamps, provider settings and provider identifiers are excluded.
