# Native Base64 for HTTP and packaged assemblies

**28 December 2026.** Prefer native typed-array methods when present. Keep the existing fallback. The largest measured improvement was on buffered JSON responses. Cold startup and very small responses showed little consistent change.

## HTTP messages

The [HTTP adapter](../src/EdgeBridge.Cloudflare/http.mjs) still exchanges canonical Base64 with System.Text.Json. Check encoded length before decoding, reject whitespace explicitly, require strict padding and unused bits, then check decoded length. The fallback decodes and re-encodes to enforce the same rule. A malformed record fails before delivery. The [test corpus](../tests/http/base64.test.mjs) also covers the last valid and first invalid sizes, all byte values, simultaneous requests, cancellation, recovery, both workerd modes and a forced fallback.

Eight pairs of fresh local workerd processes used the same packaged TransportCheck consumer, default scheduler, one persistent connection per process and a rotating case order. Each process warmed up on 21 requests. Each measured request required the expected status, length, media type and exact JSON bytes. Only the HTTP conversion path varied within a pair. This predates the independent assembly-loader change. See [measurements](results/codec.json).

| Workload | N per path | Fallback p50 / p95 / p99, ms | Native p50 / p95 / p99, ms | Mean process CPU, ms per request, fallback to native |
| --- | ---: | ---: | ---: | ---: |
| 30 B GET | 512 | 6.84 / 10.52 / 18.53 | 6.65 / 9.79 / 21.39 | 4.05 to 3.71 |
| 60 KiB GET | 256 | 17.18 / 31.84 / 230.87 | 13.09 / 18.32 / 23.03 | 18.71 to 9.31 |
| 60 KiB POST and echo | 192 | 25.01 / 37.29 / 98.70 | 20.36 / 27.92 / 35.51 | 23.77 to 16.77 |
| 240 KiB GET | 384 | 45.22 / 78.99 / 253.93 | 29.93 / 43.84 / 191.10 | 47.57 to 29.13 |

A [second comparison](results/codec-guarded.json) substituted the same experimental guarded dispatcher on both sides, before the opt-in switch. The 240 KiB median dropped from 42.02 to 25.79 ms. Its p99 rose from 132.76 to 155.71 ms. The POST p99 rose from 115.12 to 240.35 ms. One or two observations can move these tails. Percentiles use nearest ranks on pooled measurements. Repeated observations share processes. The two comparisons validated 5,376 measured responses and 672 warmups.

### Intermediate strings

A separate [instrumented test](strings.mjs) counts the lengths returned by the fallback operations in disposable isolates. Both workerd modes reproduced the following counts three times. The native path made zero calls to these string helpers.

| Case | Request binary string | Response atob | Response btoa for validation | Temporary string code units avoided |
| --- | ---: | ---: | ---: | ---: |
| 240 KiB GET | 0 | 245,760 | 327,680 | 573,440 |
| 60 KiB POST and echo | 61,440 | 61,440 | 81,920 | 204,800 |

The Base64 field still occupies 327,680 characters for the large response and 81,920 per direction for the echo. These counts exclude engine internals, managed memory, intermediate concatenation and the final envelope. Heap allocation bytes per request remain unmeasured. At the 240 KiB step the median Linux process high-water mark was 293.91 MiB on fallback and 227.94 MiB on native. This cumulative value includes startup, runtime and earlier requests. It cannot establish an isolate or admission limit.

## Assembly loading

The packer supplies canonical local assembly data. The loader can convert those strings directly to bytes. Both decoder paths boot both SDK modes in both workerd configurations. The native test checks the decoded assets against the original decoder.

In [18 alternating pairs](results/cold-decode.json), only the loader changed in a small greeting bundle with the experimental dispatcher. All 36 first responses matched. First HTTP excludes time to listen. Its median was 606.81 ms on the old loader and 616.65 ms on native. The median of within-pair changes was −4.87 ms and 10 of 18 pairs were faster. Median process CPU was 1,238.98 and 1,240.12 ms. Peak process RSS was lower in 15 pairs, with a paired median reduction of 2.44 MiB. This is weak evidence for a memory benefit and no clear startup speedup.

## Reproduce

Use the [pinned Linux setup](../README.md#run-all-development-checks). Measurements used x86-64, .NET SDK 10.0.405, Mono 10.0.16 and workerd 2026-12-17. Raw files record affinity and module identities. There was no hosted deployment or provider capacity test.

```bash
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
python3 -B benchmarks/codec.py benchmarks/results/codec.json
python3 -B benchmarks/codec.py benchmarks/results/codec-guarded.json
python3 -B benchmarks/cold.py benchmarks/results/cold-decode.json
node --test tests/http/base64.test.mjs
```

For a new HTTP comparison use a fresh output path. To isolate the loader, build the original bundle from the #27 merge in a separate directory. These commands use the default scheduler. For a separate dispatcher comparison, pass the same dispatcher to both variants using the optional `--dispatch` argument of `codec.py` with a retained transport bundle.

```bash
lab=$(mktemp -d)
EDGEBRIDGE_CODEC_OUTPUT="$lab/codec.json" bash tests/sdk/run.sh
mkdir "$lab/stock"
git archive 2d5a812 | tar -xf - -C "$lab/stock"
(cd "$lab/stock" && bash benchmarks/build.sh "$lab/bundle")
python3 -B benchmarks/cold.py "$lab/bundle" src/EdgeBridge.Runtime.Mono/load.mjs "$lab/cold.json"
```
