# C# selects the export. Which layer should carry the bytes?

**Local #47 experiment.** Only for an opaque, fixed, versioned object whose content the application is authorized to deliver unchanged. The ASP.NET Core Worker executed on every request. Moving the 256 KiB payload out of the managed round trip changed the largest cost in this fixture.

## Two runs of the same four policies

The same [C# assembly](Program.cs) checks a synthetic approval, revision and unsupported ranges in every arm. The same [producer](source.mjs) supplies the entire object at once or writes 1 KiB pieces. The [Worker](entry.mjs) assigns the internal policy and selects the object from a constant allowlist. The local fixture has no external data, real identities or secrets.

* **Stock.** The app reads one named HttpClient response with a 4 KiB application buffer, checks the version, size and EOF, then emits the complete result through ASP.NET Core. This is a buffered response through EdgeBridge.
* **Window.** The application is unchanged. The experimental reader uses 32 KiB windows and the ordinary reader at the tail. This is the #72 optimization.
* **Host buffer.** A positive managed decision returns a private 204 control response identifying the approved v7 object. The host checks that decision, opens exactly that object once, checks metadata and gathers the bounded result to EOF in a 256 KiB destination. Only then does the caller get 200. This saves both the fetch-body transfer into .NET and the reply-body transfer back. The measured change includes stopping the application and its request scope before the host fetch.
* **Direct stream.** The same decision and metadata checks, followed by stream forwarding with no final length check in the app. A late failure has different semantics.

### Warm median total time in milliseconds

Each number is the median of eight complete responses on a loopback listener. Each slash separates the first and second runs. The client alternated shapes, rotated policy order and checked every payload byte outside the timed interval. The ratio divides the two medians in the matching run.

| workerd | Producer | Stock | Window | Host buffer | Direct stream | Stock ÷ host buffer |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Plain | Contiguous | 336.75 / 337.87 | 84.44 / 83.86 | 11.11 / 10.18 | 8.50 / 9.72 | 30.30× / 33.18× |
| Node compatibility | Contiguous | 336.78 / 330.83 | 84.80 / 86.54 | 9.83 / 9.57 | 9.11 / 8.82 | 34.27× / 34.57× |
| Plain | 1 KiB writes | 1,210.02 / 1,189.06 | 1,250.57 / 1,178.47 | 19.03 / 17.57 | 15.96 / 15.26 | 63.57× / 67.69× |
| Node compatibility | 1 KiB writes | 1,193.62 / 1,170.62 | 1,182.56 / 1,179.96 | 18.11 / 16.92 | 21.35 / 18.97 | 65.92× / 69.18× |

Across both runs, the host buffer won 64 of 64 paired observations versus stock and 63 of 64 versus the window. An 84.345 ms host-buffer observation in the seventh timed round of the first Node-compatible contiguous run remains in the evidence. The direct stream beat the host buffer in 36 of 64 pairs. With only eight samples in each cell the nearest-rank p95 is the maximum.

### Whole workerd process CPU, milliseconds

| workerd | Producer | Stock | Window | Host buffer | Direct stream |
| --- | --- | ---: | ---: | ---: | ---: |
| Plain | Contiguous | 63.73 / 62.59 | 42.56 / 39.59 | 5.34 / 4.79 | 3.87 / 3.58 |
| Node compatibility | Contiguous | 66.67 / 57.63 | 45.25 / 46.14 | 4.70 / 4.62 | 3.88 / 3.65 |
| Plain | 1 KiB writes | 157.85 / 145.21 | 182.47 / 132.11 | 14.86 / 11.65 | 11.34 / 10.09 |
| Node compatibility | 1 KiB writes | 158.76 / 128.71 | 138.67 / 140.29 | 13.21 / 11.29 | 16.89 / 14.42 |

The clock covers the entire workerd child, including the producer, asynchronous runtime activity and instrumentation. The external Node driver times each request through the final byte. The Linux helper uses the named child’s process CPU clock and records cumulative peak RSS. The four whole-process peaks ranged from 280,968 to 290,448 KiB across all arms. These peaks cannot be assigned to any policy or compared with a provider's isolate limit. The managed thread allocation delta is present only for the two managed body paths. A missing delta means unknown.

## Why direct streaming is a different product decision

The fault case emits 257 correct bytes, waits 150 ms, then aborts. In all four runtime trials the three buffering policies returned an empty 502. Direct streaming exposed 200 and 257 bytes followed by a failed body read in all four. That behavior rules it out where the previous all-or-error response is required. The pause-only case demonstrates the tradeoff. In the first run the direct stream delivered a byte within 9 ms in both modes. The host buffer waited over 160 ms, including the deliberate pause.

The two complete passes contain 456 application calls, 400 producer calls counted at the app adapter and 256 timed responses. Missing approval, unknown item and unsupported range stopped before any producer call. These are synthetic 403, 404 and 416 controls. A different version, unavailable source, absent size, short declaration and oversized result produced empty 502s. The success and error checks include status, selected response headers, bytes or validated partial prefix, number of sends, application identity, dispatch count, terminal counters and a successful recovery after the deliberate failure.

## Boundaries

Keep the managed path for validation of content, filtering, conversion, response middleware, application-level auditing of delivery, or ownership that must extend through the last byte. The synthetic producer is trusted to supply the bytes it labels. A version label and a declared length alone cannot establish trust. The fixture accepts one fixed item, offers no real range support and implements no general HTTP proxy. A new approved endpoint needs its own opt-in policy, per-request and aggregate admission, cancellation, delivery audit, cache rules, validators, retry and deployment evidence. The SDK's zero pending counters describe managed work. The host can still be fetching after the 204. No hosted export, billing, client-disconnect or public CDN claim follows.

## Reproduce

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

Run the offline checks with Node 24.24.0. The assertions retain the direct stream failure.

```bash
node check.mjs
node check.mjs repeat.json
node --test check.test.mjs
```

For a fresh Linux x64 run use Python 3, glibc, procfs, an absolute WORKERD pointing to the native 2026-12-17 binary, and a writable scratch copy. The harness binds only to loopback and blocks unconfigured outbound fetches. From this directory run the following.

```bash
node run.mjs ../fixtures/relay > fresh.json
node check.mjs fresh.json
```

The [build](build.sh) runs from [the pinned checkout](https://github.com/Gabsch/EdgeBridge/tree/d72ad421059ff41e83bc316c015381cfd292b53d). Provide a fresh output directory and set DOTNET_ROOT, DOTNET_CLI_HOME and PATH to use SDK 10.0.405 and its cached Microsoft packages. The recorded consumer uses Mono 10.0.16 and EdgeBridge 0.4.0-alpha.2. The two runtime configurations share the same 15-module application. The offline checks pin their recorded digests. A new build may have a different assembly ID.
