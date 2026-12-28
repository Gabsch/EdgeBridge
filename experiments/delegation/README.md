# Does moving gzip into the Worker pay off?

**Decision for #47 and #49.** Keep the framework default. A host codec looks promising for large incompressible exports. The measured benefit depends on the data and how the managed writer reserves space. This is a local provider experiment. HTTP response compression middleware, edge compression rules and the production bridge are unchanged.

## Reproduce

From the repository root on Linux x64 with the pinned SDK and workerd installed, run

```bash
bash experiments/delegation/run.sh "$PWD"
```

The disposable SDK consumer exposes one POST /export handler. The same Worker build and application select one implementation at startup. The request cannot choose the provider. The contract is a bounded in-memory export of at most 65,536 bytes, delivered as application/gzip, with byte-exact decompression. No Content-Encoding, implicit HTTP negotiation, streaming, partial flush, signature or compressed-byte identity guarantee.

- The framework path uses GZipStream at Optimal, a MemoryStream and an exact-size writer copy.
- The [host path](entry.mjs) uses [node:zlib](https://developers.cloudflare.com/workers/runtime-apis/nodejs/zlib/) gzipSync at level 6 and returns a byte array to the managed writer.
- The [view path](Worker.cs) uses the same host compressor and copies directly to a borrowed Span through JSType.MemoryView. The output reservation is input length plus 128 bytes, checked before copying. The view lives only during the synchronous import. A Node Buffer passed directly to MemoryView.set failed in the first prototype. An exact Uint8Array over the correct offset and length succeeded. The input still crosses as a copied byte array.

## Behavior first

On the raw empty-write control, GZipStream emitted zero bytes. Both host implementations emitted a 20-byte empty gzip member. These differ observably. The application explicitly returns 204 with no export for empty input in all variants. The control remains separate and must still reproduce the difference. Inputs of 65,537 bytes must be rejected with 413. Every nonempty accepted result is decompressed externally and compared byte for byte, including Unicode, repeated text and deterministic pseudo-random bytes. This does not justify replacing an existing empty-file contract.

## Results

[First run](first.jsonl) and [repeat](repeat.jsonl) on .NET SDK 10.0.405, browser-wasm 10.0.16, Node 24.24.0 and local workerd 2026-12-17 with V8 16.0.141.12. All use the same 13 SDK modules (8,520,760 raw bytes, 3,269,174 summed gzip bytes before the test wrapper), compatibility date 2026-01-01, new_module_registry, enable_request_signal and nodejs_compat. Figures are median milliseconds to receive the full HTTP response in each run.

| Input | GZipStream | Host array | Host view | Median managed bytes, framework / array / view |
| --- | ---: | ---: | ---: | ---: |
| 256 B repeated | 8.914 / 11.246 | 8.837 / 11.487 | 8.197 / 11.993 | 720 / 320 / 400 |
| 64 KiB repeated text | 15.913 / 15.329 | 15.542 / 15.766 | 15.204 / 15.387 | 1,448 / 520 / 65,680 |
| 64 KiB noise | 24.230 / 25.336 | 22.517 / 23.578 | 23.603 / 22.015 | 319,800 / 131,184 / 65,680 |

The noise case produced 65,576 bytes on all three paths. The view saved managed allocations by avoiding an intermediate result. On text, its worst-case reservation cost over 100 times the host array allocation. The framework emitted 452 bytes and the host 226. For small inputs and text the median ranking changed between trials. A blanket provider switch is unwarranted.

The external driver records one first request per process, runs controls and five warmups per fixture, then uses all six provider orderings in blocks of 20 sequential requests. Two trials give 2,160 timed responses. The raw files include p95, block medians and approximate process CPU from Linux clock ticks. Allocation counters cover the managed compression and writer call only. JS allocations, external memory, provider cost, peak RSS and live edge performance are unknown. First requests include startup and are order-biased. Other local build activity shared the machine. Keep this opt-in and avoid CI timing thresholds.
