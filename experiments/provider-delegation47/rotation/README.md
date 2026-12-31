# Warm binding selection under a named C# HttpClient

**Local workerd · 31 December 2026 · [#47](https://github.com/Gabsch/EdgeBridge/issues/47) and [#45](https://github.com/Gabsch/EdgeBridge/issues/45)**

The deliberately fixed blue control passed every C# byte check. Four of its eight requests reached the wrong provider. Switching the binding per invocation selected the requested provider on all 22 checked reads, including four cancellations. The same managed application stayed warm throughout each runtime trial.

## Design

A local HTTP driver calls a Worker in four separate batches. The Worker has ten service bindings to one app. The workerd configuration uses the installed schema's `ServiceDesignator.props.json` to supply a fixed slot, revision and test policy to the app through `ctx.props`. The app chooses between two separate synthetic services. Both return the same content for a given input, along with a diagnostic label that identifies the provider. A conflicting test header is present on every valid incoming call and ignored by the selection code.

The app reuses one EdgeBridge Worker instance. A request-local closure captures the selected binding and passes it as `HTTP_ORIGIN` to the SDK for that dispatch only. The existing [C# application](Program.cs) uses a named `IHttpClientFactory` client at a constant address, with the original 4 KiB read buffer. The application validates every byte. Provider identity is checked separately in the test adapter. No SDK code was changed.

## Observations

| Across plain and Node-compatible workerd | Result |
| --- | --- |
| Empty props before first valid call | Two 503 responses. Neither started Mono. |
| Empty, missing revision, stale slot/revision combination, unknown slot, or extra field after startup | Ten 503 responses. Dispatch and send counters unchanged. |
| Forced blue control, requested blue, green, green, blue per mode | Eight complete 4,097-byte replies. Four provider mismatches by design. |
| Per-dispatch policy | 22 of 22 correct provider labels. Eighteen complete reads and four intentional cancellations. |
| Deliberately crossed mapping with response check enabled | Both attempts observed blue where green was expected. Each returned managed `http-error` with zero accepted bytes. No retry. |
| Final identity and lifecycle | 16 managed operations started and completed per host. One Mono start, 18 SDK dispatches including the two identity reads, zero pending work. |

In each mode two overlapping pairs switched which provider supplied the waiting stream. While one C# read waited after a 257-byte prefix, its sibling completed a 4,097-byte reply on the other provider. Activity reached two, and the sibling observed an outstanding exchange. The held request then cancelled, signaled the outbound request and drained. Both providers served subsequent full replies through that same host.

The C# test endpoint wraps each managed result in a diagnostic HTTP 200. Its managed outcome distinguishes an error from a successful read. The crossed case catches a mismatch **after** a request reached the provider. A response label cannot authorize a destination or prevent a request from being sent. Resolve allowed destinations before dispatch.

The recorded warm sequence of four checked reads took 27, 28, 26 and 28 ms in plain mode and 27, 27, 25 and 27 ms with Node compatibility. Each reported 30,736 managed bytes allocated on the current thread. Local elapsed times include the service and result recording. The forced control changed semantics, its first send also paid startup costs, and the run order was fixed. No speedup or CPU, cost or memory limit estimate follows.

## Decision and limitations

Keep warm managed services independent of request-specific provider state. Validate the current binding policy before dispatch, pass the selected service through the existing per-request interface and retain provider-specific evidence alongside content checks.

The graph and allowed revisions were static. Selection changed across requests. This does not measure a live binding edit, old revision revocation, actual credential rotation, remote placement, server affinity in production, hosted Workers or Sites. There were no credentials or real user data. The fixed control deliberately sends every request to blue. It demonstrates a measurement blind spot and makes no claim that the SDK defaults to that behavior.

## Replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

The archived trial used Node 24.24.0, native Linux x64 workerd 1.20261217.1, date 2026-01-01, EdgeBridge 0.4.0-alpha.2 and the same 15-module ReaderCheck build as the hosted #72 trial. The local graph blocks ambient outbound traffic. The verifier checks the source hashes, module digest set, assembly ID and all recorded transitions.

Run inside this directory for the offline checks.

```bash
node verify.mjs
node --test verify.test.mjs
```

For a new local trial use [the pinned checkout](https://github.com/Gabsch/EdgeBridge/tree/d72ad421059ff41e83bc316c015381cfd292b53d) and a locally built reader bundle. The driver uses a temporary copy and removes it when finished.

```bash
export EDGEBRIDGE=/absolute/path/to/EdgeBridge
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs ../fixtures/reader > fresh.json
node verify.mjs fresh.json --built ../fixtures/reader
```

An overloaded machine can change the relative completion order. If the overlap check fails, inspect the event order before drawing conclusions.
