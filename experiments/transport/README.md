# Body transfer on Mono

This loopback experiment for [#25](https://github.com/Gabsch/EdgeBridge/issues/25) and [#33](https://github.com/Gabsch/EdgeBridge/issues/33) uses a single instrumented application and four transport variants. It leaves the SDK, package feed and wire contract in the checkout unchanged. The application exposes diagnostics and controls. Keep it on loopback.

For the subsequent SDK implementation, use [the SDK property](../../sdk/README.md#choose-the-body-transport). This historical overlay replaces the SDK transport in the temporary checkout to keep the original four variants comparable. Its results describe those variants, including their diagnostic hooks.

## Reproduce

Use the [repository toolchain](../../README.md#run-all-development-checks) on Linux x64 with Python 3.11 or later, Node, GNU patch and procfs. Use a fresh directory for each build. The harness refuses to overwrite a measurement.

```bash
export WORKERD="${WORKERD:-$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
out="$(mktemp -d)"
bash experiments/transport/build.sh "$out"
python3 -B experiments/transport/trial.py "$out" --verify
python3 -B experiments/transport/trial.py "$out" --verify --node
python3 -B experiments/transport/trial.py "$out" "$out/plain.json"
python3 -B experiments/transport/trial.py "$out" "$out/node.json" --node
```

[build.sh](build.sh) applies the [overlay](transport.patch) to a temporary source tree and uses the isolated consumer feed. After checking the packaged module hashes, [trial.py](trial.py) adds a loopback entry point and a local echo service. All four variants use the same published assemblies, generated JSON metadata, ASP.NET Core endpoints, scheduler settings and conservative transfer charge. Instrumentation is present in all variants.

| Mode | Request | Reply |
| --- | --- | --- |
| fallback | Eager, Base64 inside JSON, native helpers disabled in the temporary codec | JSON with Base64 |
| native | Eager, existing native Base64 helpers | JSON with Base64 |
| binary | Eager, owned byte array with JSON metadata | Metadata on completion, then one Take by invocation ID |
| lazy | Same binary path, defer a known nonempty body to the first nonempty asynchronous read | Same as binary |

## What changes at the boundary

[Transfer.cs](Transfer.cs) uses the generated Mono array marshaller. Each successful direct call exchanges a byte array at entry and another at Take, even for an empty response. A transfer slot belongs to one invocation and is removed on Take or final release. The managed live reservation lasts through response construction. No pointer or borrowed view survives a suspension. A 240 KiB response avoids 327,680 Base64 characters in the JSON envelope. A 60 KiB echo avoids 81,920 characters each way. Copies into the input buffer, application buffers, response snapshot and array marshaller still cost memory. These counts describe the visible data movement. They exclude runtime-internal copies.

The lazy variant buffers the entire bounded payload on first demand. A dedicated input operation can overlap the owner's ORIGIN exchange. The managed import waits for completion and then consumes the owner's byte array synchronously. A successful deferred read adds those two calls and one nonempty inbound array transfer. Cancellation posts a flag for the original invocation to act on. Concurrent reads fail. An unread stream is canceled under the Worker lifetime. The application size feature can reject a declared length before pulling the body.

Only positive Content-Length values surviving header filtering are candidates for deferral. Unknown lengths, including chunked requests, stay eager to enforce the hard cap. For a consumed body the codec checks actual bytes against the declared length and transport cap. Early responses rely on host framing and discard the unread input. A zero-byte codec count says nothing about bytes already accepted by workerd. A different host would need to demonstrate equivalent framing guarantees. This is a bounded first-read experiment, with no streaming API or deployment support.

## Method

The performance run rotates variant order across four rounds and starts a fresh local workerd per variant per round. Each process receives a first small GET over an established TCP connection, four warm-ups per case, then 32 requests per case in rotating case order. Each warm cell has 128 observations. Four first-use samples only support a descriptive median. All bodies are synthetic. The client checks status, framing, binary content type, application marker and exact bytes where applicable.

The small GET returns 30 bytes. The download returns 240 KiB. Echo, authorization and overlap each send 60 KiB. The overlap case submits four requests together and includes Task.Yield and a six-millisecond delay. The denial checks the anonymous principal against an ASP.NET Core claim policy and returns 401 on failure. The other cases use a single lane. The authorization test does not measure a real identity provider.

Client time runs from write through the final byte, with nearest-rank percentiles. CPU is the Linux process CPU clock delta per request including background threads. Each batch also records wall time, process high-water RSS, the managed allocation delta, generation collection counts, dispatch starts, scheduler ticks, explicit reply takes, deferred pulls, unread bodies and codec input bytes. Allocation deltas include the metrics call. First-use totals include startup. Overlapping requests share the measurement interval. Process RSS and the server's admission charge measure different things.

## Correctness before timing

[verify.mjs](verify.mjs) runs independently from timing. All four variants passed in plain [workerd](verify-plain.jsonl) and with [Node compatibility](verify-node.jsonl).

* Reuse the [aggregate reservation probe](../hosting/buffers.mjs). Fifteen holders kept 15 MiB charged. All 24 small siblings succeeded, all 24 excess responses were empty 503s, and recovery returned 256 KiB intact. The response charge peaked at 15,729,268 bytes. The binary variants deliberately retain the conservative Base64 transfer estimate.
* Reuse the [inbound fixture](../hosting/verify-inbound.mjs) for gzip input, damaged data, exact and excessive decoded lengths, multipart parsing, disk spill, rewind, four live owners and a reset. All 18 admitted scopes completed and disposed. No files remained.
* Exercise binary content, including zero and the Base64 remainder lengths, 65,536 and 65,537 byte inputs, chunked input and 262,144 and 262,145 byte replies. An abort among eight simultaneous requests must discard the prefix, preserve the other seven byte patterns and recover. Interrupt a partial upload after observing the codec consume bytes. A sibling and a subsequent echo both have to succeed.
* Use an independent ORIGIN call during a read. For deferred input, attempt a second read during a stalled first read, require rejection, cancel the first read with a caller token and require the endpoint's 408 before the invocation deadline. Check active managed owners, transfer slots, live reservations and abandoned reservations all reach zero.
* The three early exits are a host policy rejection, a failed authorization check and a four-byte endpoint limit. Eager modes read 61,440 bytes each time. The lazy codec read zero for each. The 401 and 413 paths also count unread cleanup registrations.
* [controls.mjs](controls.mjs) checks the two direct codecs against synthetic inconsistent declarations, body detection for empty and chunked messages, excessive lengths, the wrong reply type and a mismatched reply length. This isolates codec behavior from the HTTP listener.

## Local results, 29 December 2026

The [plain](plain.json) and [Node compatibility](node.json) runs use the same published module digest from [89dee3a](https://github.com/Gabsch/EdgeBridge/tree/89dee3af192b92cb08881376fed89bcc4242991f) with this overlay. Linux x64, SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. Across the two configurations the client checked 5,120 timed warm requests and 32 timed first requests. The execution environment restarted between completed measurement series. Compare variants within each configuration. The table shows selected warm cases.

| Case | Mode | Plain median / p95 (ms) | Node median / p95 (ms) | Mean managed bytes, plain / Node |
| --- | --- | ---: | ---: | ---: |
| 30 B GET | native | 8.22 / 17.85 | 9.33 / 14.11 | 6,195 / 6,195 |
| 30 B GET | binary | 8.30 / 15.15 | 7.89 / 11.56 | 6,314 / 6,314 |
| 240 KiB GET | native | 32.85 / 61.95 | 39.59 / 72.08 | 1,677,074 / 1,677,074 |
| 240 KiB GET | binary | 14.37 / 23.39 | 15.30 / 32.97 | 1,021,853 / 1,021,853 |
| 60 KiB echo | native | 19.04 / 27.33 | 22.71 / 66.52 | 711,459 / 711,459 |
| 60 KiB echo | binary | 10.43 / 26.50 | 9.45 / 25.56 | 383,902 / 383,902 |
| 60 KiB echo | lazy | 15.75 / 20.82 | 16.37 / 26.95 | 386,593 / 386,590 |
| 60 KiB denied | native | 15.12 / 26.35 | 17.72 / 37.71 | 233,579 / 233,579 |
| 60 KiB denied | binary | 9.72 / 19.05 | 9.86 / 16.78 | 69,910 / 69,910 |
| 60 KiB denied | lazy | 10.36 / 22.70 | 9.82 / 17.57 | 8,534 / 8,534 |
| Four concurrent sends | native | 70.16 / 110.78 | 75.38 / 120.97 | 713,362 / 713,337 |
| Four concurrent sends | binary | 26.77 / 69.82 | 25.71 / 55.57 | 385,830 / 385,816 |
| Four concurrent sends | lazy | 30.94 / 62.41 | 34.74 / 66.25 | 387,445 / 387,449 |

The 240 KiB download allocated 655,221 fewer managed bytes per request using direct transfer. Mean workerd CPU fell from 37.21 to 14.09 ms in plain mode and from 40.48 to 13.50 ms with Node compatibility. The generation 2 collection count across those batches fell from 13 to 8 each time. The fallback's median was 60.09 and 61.98 ms respectively. The 60 KiB echo saved 327,557 managed bytes with direct transfer. The 30-byte GET added 119 managed bytes, with median timing order reversing between configurations.

Delaying the pull saved another 61,376 managed bytes when authorization failed. For an accepted echo the extra two calls and roughly two additional scheduler ticks took time. The median rose in both modes. Keep these decisions separate.

First-use medians for the four variants ranged from 0.88 to 1.62 seconds. Tail values were unstable. For example, plain overlap reported 618 ms at p99 with native conversion and 192 ms with direct transfer. One shared machine and 128 warm samples give little evidence about rare events. To see the complete table including fallback, first use, CPU, throughput, p99, GC and operation counts, run the summary against the stored measurements.

```bash
python3 -B experiments/transport/trial.py experiments/transport/plain.json
python3 -B experiments/transport/trial.py experiments/transport/node.json
```

**Decision.** Keep the shipping envelope and eager reads for now. Qualify direct transfers first with a size sweep, the authenticated document workflow, a versioned fallback and independent hosted runs. Retain the same admission charge until actual simultaneous storage is measured. Treat deferred reads as a separate option for applications with frequent early rejections. Neither these timings nor the diagnostic bundle establish provider limits, hosted startup cost or a threshold for switching formats.
