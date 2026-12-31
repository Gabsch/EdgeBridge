# Opaque export admission after the C# decision

Local [#47](https://github.com/Gabsch/EdgeBridge/issues/47) experiment · 31 December 2026

**Three 257-byte prefixes occupied 768 KiB of staging capacity.** The next approved export got an empty private 503 before allocation or producer contact. A denied request still got 403, a different object got 404, a range got 416, and the managed identity endpoint returned the original assembly ID.

The unchanged [ASP.NET Core consumer](../relay/Program.cs) must return 204 and the exact v7 permit. Only then can [the adapter](entry.mjs) reserve a full 256 KiB array from an illustrative three-array limit per JS module instance. Reservation happens synchronously before the service binding fetch. The receiver must supply the expected status, version, declared size, no content encoding and a complete body through EOF. The adapter returns no partial body on failure. Every reservation ends in a finally block after unlocking the reader.

| Observation in each trial | Staging charge after the step | Outcome |
| --- | ---: | --- |
| Three open reads, each holding 257 bytes | 768 KiB | Three data requests at the independent producer |
| Fourth valid permit | 768 KiB | 503, zero staging bytes allocated, no additional data request |
| Producer aborts after the prefix | 512 KiB | Empty 502 |
| Replacement export uses the freed slot | 512 KiB | Full 200 response, deliberately left unread in Node |
| Cancel another pending read | 256 KiB | Producer observed cancellation |
| Healthy sibling completes | 0 | All 262,144 bytes verified |
| Recovery export completes | 0 | All bytes correct, then Node read and verified the replacement |

**Cancellation needed a deadline.** In four local trials, Node's explicit socket reset triggered the Worker request signal. In four trials with `ClientRequest.destroy()`, Node confirmed the socket had closed but no signal reached the pending gather before its 1,100 ms deadline. The reset path recorded 499 internally and the local-close path recorded 504 internally. Neither client received a status. Four controls kept the client connected and received an empty 504 at the deadline. All 12 producer streams canceled. The adapter uses `ctx.waitUntil` to keep the bounded cleanup promise alive. The healthy and fault arms have a longer safety deadline. These observations concern this loopback HTTP stack. They do not predict hosted disconnect behavior.

The [first capture](results.json) and [repeat](repeat.json) were byte-identical across plain and Node-compatible workerd. Combined, 132 managed dispatches yielded 72 valid permits, 12 capacity refusals, 60 released gather arrays and 36 complete bodies. Diagnostics and release commands bypass C# and are separate from producer data calls. All final pending counters were zero.

The cap covers only JS staging arrays. Releasing a reservation does not establish when physical memory becomes available. A successful response leaves the staging ledger at handoff. The client had not consumed the replacement body when the recovery export completed. Transport buffers, response storage, producer allocations, Mono memory, garbage collection and other isolates remain outside the ledger. This is an experimental route policy for opaque data. The fixture uses fixed synthetic approval inputs.

## Replay

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

From this directory use Node 24.24.0 for the offline checks. The 15 RelayCheck module digests are recorded. No installation or account is required.

```bash
node check.mjs
node --test check.test.mjs
```

For a fresh local run use the native Linux x64 executable for workerd 1.20261217.1. The [driver](run.mjs) creates a disposable copy of the bundle, uses the [shared loopback server](../bursts/server.mjs), and blocks ambient outbound fetch. A different socket stack or a busy host can change which cancellation arrives first. Retain deviations for inspection.

```bash
export WORKERD=/absolute/path/to/node_modules/@cloudflare/workerd-linux-64/bin/workerd
node run.mjs > fresh.json
node check.mjs fresh.json --built ../fixtures/relay
```
