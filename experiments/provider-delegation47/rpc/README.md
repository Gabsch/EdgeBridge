# Does an RPC byte stream improve a named C# HttpClient?

**Local workerd · 31 December 2026 · [#47](https://github.com/Gabsch/EdgeBridge/issues/47) and [#72](https://github.com/Gabsch/EdgeBridge/issues/72)**

**Retain the ordinary HTTP service binding for this client.** A native RPC stream carried all the expected bytes after we opted in to forwarding the request's abort signal. It did not reduce the number of blocks, managed reads or scheduler events relative to HTTP with the same reader. Cancellation before headers also produced different JavaScript results at the two boundaries.

## What crossed the binding

All three routes call the same [synthetic producer](source.mjs) on one separate WorkerEntrypoint service. The [adapter](entry.mjs) passes the original SDK-created Request, including its cancellation signal.

| Route | Request to the provider | Return to the app |
| --- | --- | --- |
| HTTP | Service binding fetch | Fetch Response |
| RPC response | RPC method taking the Request | Native Response containing its body stream |
| RPC bytes | RPC method taking the Request | Object containing status, Headers and the native body ReadableStream |

The RPC bytes case passes the stream itself. No complete-body conversion, content re-encoding or new managed wire format was added. The producer uses the same fixed-size byte array or a FixedLengthStream fed by 1 KiB writes. Both supply the same matching length. The SDK still uses its original Base64 v1 boundary. The unchanged [C# consumer](../bursts/Program.cs) checks the task identity and every byte through a 4 KiB application buffer. The fixture checks the reported length, managed outcome and EOF separately.

## The compatibility decision is on the sending side

The application sends the Request over RPC. We tested the `enable_abortsignal_rpc` flag on each side under the pinned compatibility date 2026-01-01. The underlying SDK flags were `new_module_registry` and `enable_request_signal`. Each setting ran once in plain workerd and once with `nodejs_compat` added to the application.

| Additional flag on | RPC complete fixed bodies | HTTP complete fixed bodies | Scope |
| --- | ---: | ---: | --- |
| Neither service | 0 / 8 | 4 / 4 | Fixed-body control |
| Origin only | 0 / 8 | 4 / 4 | Fixed-body control |
| App only | 8 / 8 | 4 / 4 | Fixed-body control, then cancellation and recovery |
| Both | 8 / 8 | 4 / 4 | Fixed-body warm-up, then timed matrix, cancellation and recovery |

The 16 failed calls surfaced as managed HTTP errors with zero accepted bytes. The local runtime reported disabled AbortSignal serialization. No corresponding call appeared in the source service's in-memory event list. The last HTTP control succeeded on each affected host. Do not remove the application's cancellation signal to make an unsupported transfer succeed.

## Timing with both sides opted in

The [plan](plan.mjs) rotates all six combinations of route and reader through every position across six rounds. It reverses order in the Node-compatible process. Each timed cell contains six observations per runtime, with identical payload salts across all routes and both readers for each comparison. Identity checks, warm-ups, configuration controls and recovery reads are outside the 144 timed samples.

| Producer | Route | Ordinary reader, ms | 32 KiB candidate, ms | Wins vs HTTP, ordinary / candidate |
| --- | --- | ---: | ---: | ---: |
| Contiguous | HTTP | 341.60 | 88.11 | Reference |
| Contiguous | RPC response | 338.57 | 88.02 | 4 / 8 |
| Contiguous | RPC bytes | 338.18 | 88.25 | 4 / 7 |
| 1 KiB writes | HTTP | 1,211.27 | 1,206.60 | Reference |
| 1 KiB writes | RPC response | 1,194.47 | 1,219.79 | 8 / 5 |
| 1 KiB writes | RPC bytes | 1,214.45 | 1,196.78 | 8 / 7 |

Each timing cell shows the median elapsed milliseconds across 12 calls. The last column counts RPC calls faster than the HTTP call with the same reader, producer, runtime and salt. The candidate uses [32 KiB BYOB reads](../bursts/binding/reader.mjs) while an entire window fits the declared remainder. It accepts short reads immediately and returns to the ordinary reader for the tail and EOF.

Changing the reader won **36 of 36 contiguous pairs** across all three routes. On every route that moved the same 256 KiB from 64 data blocks to eight. C# made 64 nonempty stream reads in both cases. Median SDK scheduler pumps fell from 133 to 21, and median managed allocation fell from 1,032,752 to 980,016 bytes on each route. The separate 32 KiB JS scratch buffer is outside that allocation counter.

With 1 KiB producer writes the candidate won **15 of 36 pairs**. Every route took 256 data blocks and 256 managed reads. The medians were 517 pumps and 1,213,616 managed bytes per timed cell. A native RPC stream did not coalesce the small writes here.

The external Node clock includes local HTTP ingress and reading the complete diagnostic reply. Linux user plus kernel CPU ticks include the application, source, transport and instrumentation in the same child process. The [summary](summary.mjs) reports aggregate process CPU milliseconds across each cell and the managed allocation delta on the current thread. Neither metric measures peak memory or provider billing. Six rounds on one warmed process per mode are insufficient for a general latency forecast.

## A canceled operation can still return a JavaScript value

Across the app-only and both-enabled configurations the driver exercised 24 groups. Each group canceled before headers, canceled during a read after 257 bytes, injected a producer failure at that same offset and then read a fresh 262,144-byte body.

* **Before headers**, all 24 managed calls observed cancellation with zero bytes. The source saw its Request signal abort in all 24. Its delayed handler catches interruption and tries to return an empty response. In eight HTTP cases the binding rejected the fetch and the source's last recorded state was still `started`. In 16 RPC cases the handler reached `returned` and the JS adapter observed the empty result. It explicitly disposed that RPC result. Managed code still accepted no response.
* **During the read**, all 24 cancellations preserved exactly 257 validated bytes. The producer's signal was aborted and its delayed writer was interrupted. Each separate producer failure yielded managed `http-error` after exactly 257 bytes. A managed success status alone would miss those outcomes because the diagnostic endpoint wraps its result in an HTTP 200.
* **Recovery** completed in all 24 groups. All five outstanding-work counters were zero on every completed SDK dispatch. The observed bindings released their reader locks. No runtime retirement or timeout was recorded.

The final archive contains 316 managed dispatches across eight processes, including 16 identity checks. Of 300 named client sends, 16 failed serialization and 284 reached the origin. There were 212 complete bodies, 48 managed cancellations and 24 injected producer errors. The matrix repeats the unsupported signal configuration found during preliminary runs. Only the recorded final matrix contributes to the table.

The source appends bounded synthetic observations to an in-memory list. The driver reads that list after the final identity check. In the cancellation trials it also waits longer than the producer's hold before reading the list. This tests one local service graph per process. A hosted graph may split across instances. No public client disconnect, arbitrary HTTP semantics, deployed Worker, Sites, subrequest accounting or remote cost has been established. A dedicated RPC contract may still be useful when the receiver needs different operations or stream ownership. These measurements support keeping the existing HttpClient route.

## Replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

From this directory use Node 24.24.0 with the recorded reader digests and burst harness. No account is needed.

```bash
node verify.mjs
node --test verify.test.mjs
node summary.mjs
```

For fresh data on Linux x64, use the native workerd 2026-12-17 binary from @cloudflare/workerd-linux-64 1.20261217.1. The driver uses loopback only, denies ambient outbound fetch and measures the workerd child through Linux procfs. It validates the 15 modules of the EdgeBridge 0.4.0-alpha.2 ReaderCheck bundle before running. The app uses SDK 10.0.405 and Mono 10.0.16.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs ../fixtures/reader > fresh.json
node verify.mjs fresh.json --built ../fixtures/reader
node summary.mjs fresh.json --built ../fixtures/reader
```

The checker pins observed transport and source behavior as well as managed results. A different chunking policy or abort completion order can fail a check even if the managed result still agrees. Review any change in isolation before using timings.
