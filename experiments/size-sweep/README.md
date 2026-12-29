# SDK body transport size sweep

This loopback experiment extends [the transport comparison](../transport/README.md) for [#25](https://github.com/Gabsch/EdgeBridge/issues/25) to the packaged SDK. The [consumer](Program.cs) uses a prebuilt document and echoes fixed-length uploads. It intentionally excludes deferred reads. No production service, account or data is involved.

## Reproduce

Use the [repository toolchain](../../README.md#run-all-development-checks) on Linux x64 with Python 3.11 or later and procfs. The [build script](build.sh) packs an unmodified SDK in an isolated feed, creates a template application and publishes it once. The harness checks module hashes with [the benchmark helper](../../benchmarks/run.py). It requires native Base64 helpers and starts fresh local processes for each combination.

```bash
export WORKERD="${WORKERD:-$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
out="$(mktemp -d)"
bash experiments/size-sweep/build.sh "$out"
python3 -B experiments/size-sweep/sweep.py "$out" "$out/results.json"
```

To inspect the stored data, run `python3 -B experiments/size-sweep/sweep.py experiments/size-sweep/local.json`.

## Method

The default configuration supplies only a transport selection callback. The other sets `bodyTransport: 'binary-v2'`. The loopback entry point requires the callback to report the expected mode before returning a response. An unnoticed fallback would invalidate the comparison. Both variants use the same published modules. No source patches, scheduling changes or external bindings are involved.

Run four rounds, each with plain workerd and then `nodejs_compat`. Alternate which transport runs first in each pair. The case order rotates across rounds and stays constant within each pair. Each process warms the fixed-size counter endpoint, then issues four untimed requests and 25 timed requests per case on a persistent connection. For each of 13 cases and four combinations, 100 serial requests contribute to the median and p95. Overall this is 5,200 measured requests. The client verifies status, framing, binary content type, application marker and exact body bytes, varying the upload pattern for each timed echo.

* Client elapsed time in `ns` covers the HTTP call through reading the final byte. It excludes payload generation and the exact byte check. Percentiles use nearest rank. `cpuNs` is the Linux process CPU clock delta during a batch, including background work.
* The final counter minus the initial counter (`allocated`) covers the batch plus one diagnostic interval. Subtract the allocation difference of two immediately preceding consecutive counter calls (`probe`) and divide by the batch size to estimate managed bytes per request. The fixed-size 32-byte diagnostics also require live and abandoned response reservations to be zero before each diagnostic reply. `gc2` records generation 2 collection count changes from the initial counter to the final one. The readings exclude JavaScript allocations and do not measure retained memory.
* The GET endpoint writes a slice from a reusable deterministic array. The POST endpoint allocates an exact-size array and reads the whole payload before writing it. Both endpoints include framework processing and application work. Compare transport modes within a given case. The results are local and exclude startup, concurrency, network deployment and provider costs.

## Local evidence, 29 December 2026

[All observations](local.json) come from one published consumer with the SDK default for the package and explicit selection in the loopback entry point. Linux x64, SDK 10.0.405, Mono and ASP.NET Core 10.0.16, local SDK 0.4.0-alpha.2, workerd 2026-12-17 and V8 16.0.141.12. The input digest covers the packaged modules before adding the driver. Plain mode uses the manifest's flags. Node mode adds `nodejs_compat`.

Here v1 uses native Base64 and v2 uses direct owned arrays. For each configuration, the round count is the number of paired rounds out of four where v2 had a lower median. The savings column subtracts mean v2 managed allocations from mean v1 allocations before rounding. Negative values mean v2 allocated more.

| Payload | Plain median, v1 / v2 (ms) | Node median, v1 / v2 (ms) | Faster v2 rounds, plain / Node | Estimated bytes saved, plain / Node |
| --- | ---: | ---: | ---: | ---: |
| GET 30 B | 10.18 / 12.10 | 9.80 / 11.48 | 1 / 2 | -105 / -105 |
| GET 256 B | 10.75 / 14.80 | 10.82 / 16.93 | 1 / 0 | 504 / 504 |
| GET 1 KiB | 11.03 / 21.08 | 12.12 / 10.88 | 0 / 3 | 2,554 / 2,554 |
| GET 4 KiB | 11.61 / 14.70 | 12.94 / 10.29 | 2 / 4 | 10,743 / 10,743 |
| GET 16 KiB | 10.08 / 10.44 | 13.88 / 11.08 | 2 / 4 | 43,512 / 43,512 |
| GET 64 KiB | 18.93 / 13.97 | 18.36 / 12.79 | 4 / 4 | 174,610 / 174,610 |
| GET 256 KiB | 42.48 / 13.55 | 36.68 / 17.10 | 4 / 4 | 698,922 / 698,922 |
| Echo 30 B | 11.46 / 13.28 | 10.83 / 14.46 | 2 / 1 | -4 / -4 |
| Echo 256 B | 11.59 / 19.25 | 10.93 / 14.14 | 0 / 1 | 1,211 / 1,211 |
| Echo 1 KiB | 12.12 / 15.43 | 14.36 / 12.07 | 1 / 2 | 5,304 / 5,304 |
| Echo 4 KiB | 12.95 / 12.43 | 14.86 / 12.29 | 3 / 3 | 21,690 / 21,690 |
| Echo 16 KiB | 13.98 / 11.95 | 14.65 / 11.70 | 3 / 4 | 87,238 / 87,238 |
| Echo 64 KiB | 22.18 / 15.66 | 33.33 / 17.46 | 4 / 4 | 349,365 / 349,365 |

**Keep direct transfer opt-in.** For the 64 KiB GET, 256 KiB GET and 64 KiB echo, v2 had lower median latency in all 24 paired comparisons. It saved approximately 699,000 managed bytes on the largest download and 349,000 bytes on the largest echo in both configurations. At 30 bytes the direct path added a small allocation. At 256 bytes the allocation advantage already favored direct transfer, but the latency medians favored Base64. GET and echo results around 1 to 16 KiB varied by configuration and round.

The machine was shared with other builds and tests. The measurements do not establish an automatic switching threshold. The two consecutive diagnostic calls differed by 5,904 to 6,000 allocated bytes depending on the transport. Small differences in estimated allocations should be interpreted cautiously. Check the real application and hosted environment before choosing a mode.
