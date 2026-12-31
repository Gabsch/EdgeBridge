# A fixed number of bytes can cost very different amounts of CPU

Private local follow-up to the [#72](https://github.com/Gabsch/EdgeBridge/issues/72) hosted failures. The previous nested performance wave returned the first six steps and then failed nine calls. Five app events reported exceededCpu, and four calls had no app event. The first failure came on the stock reader after a contiguous warm-up pair, a contiguous timed pair and one fragmented candidate response.

## Short comparisons

Each wave starts and ends with a managed identity check. Between them, the same .NET HttpClient reads six 256 KiB bodies in three pairs. The first pair warms both policies. Modes within the three pairs are candidate first, stock first, candidate first. The first seven steps of the mixed wave reproduce the earlier workload through the first failing call, including its salts. The eighth checks whether a tiny handler can still answer.

| Phases | Bodies per wave | How they enter |
| --- | --- | --- |
| 0, 1 | Six contiguous | Nested, ordinary |
| 2, 3 | Six with 1 KiB writes | Ordinary, nested |
| 4, 5 | Four contiguous then two with 1 KiB writes | Nested, ordinary |

Ordinary calls go through a service binding into the application one at a time. Nested calls enter the application once and invoke a named WorkerEntrypoint via ctx.exports.Reader one at a time. Both use a separate dependency. The salt, body, policy order, 4 KiB managed buffer, SDK, byte validation and HTTP response contract stay constant across routes. Each wave retains at most 16 logical entries when counting the caller, outer application call, eight direct or nested steps and six dependency calls individually.

## Local results

We started four separate workerd processes. Each ran all six waves in forward or reverse order, once in each compatibility configuration. Every dispatch completed and drained. All 144 bodies passed content verification. These medians exclude the entire first wave of each process for the aggregate process comparison. Each row moves 1.5 MiB per wave.

| Workload | Warm waves | Process CPU | External elapsed |
| --- | ---: | ---: | ---: |
| Contiguous | 6 | 325 ms | 1,277 ms |
| Fragmented | 8 | 885 ms | 7,191 ms |
| Mixed | 6 | 545 ms | 3,303 ms |

The 2.72× ratio of process CPU medians includes the producer writing 256 separate pieces, the service graph, scheduler, .NET code and instrumentation. The external Node driver times each request to the loopback caller through the entire JSON result. Linux process CPU comes from the child’s user and kernel ticks. The process is checked by parent and start time. Each process’s first wave is retained in the data. Two endpoints in the phase order pay for initial process work more often than the others.

The separate per-step comparison excludes identity checks and warm-up pairs within every wave. Across routes and modes there were 24 timed observations per policy per shape. The contiguous median elapsed fell from 335.5 to 84 ms, and median pump events fell from 133 to 21. Fragmented medians were 1,201.5 and 1,178 ms, with 517 pumps each. The 64 versus 8 contiguous binding blocks and the 256 versus 256 fragmented blocks reproduce the prior mechanism. Timing here uses each caller's workerd clock. The local process has no Cloudflare CPU enforcement and the data cannot explain the earlier hosted failure by itself.

## Reproduction

For a new run, first follow the [rebuild guide](../REPRODUCE.md) and work inside its temporary copy.

Use Node 24.24.0, Linux x64 and the native workerd 2026-12-17 executable from @cloudflare/workerd-linux-64 1.20261217.1. The archived compatibility date is 2026-01-01. The second local configuration adds nodejs_compat to the application. The local caller exposes a loopback driver and does not install a schedule. The [scheduled wrapper](binding/dispatch.mjs) is exercised separately against fake bindings. Only the two later durable phases use the JOBS_TEST binding.

From this directory run the following to verify saved results.

```bash
node check.mjs
node summary.mjs
node --test dispatch.test.mjs
```

With WORKERD pointing to the native binary, run a new rehearsal using a writable copy of the locally built reader. Exact timings can vary.

```bash
node rehearse.mjs ../fixtures/reader > fresh.json
node check.mjs fresh.json --built ../fixtures/reader
```
