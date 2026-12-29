# Combined pressure during protected document operations

[Issue #28](https://github.com/Gabsch/EdgeBridge/issues/28) asks whether small replies can still make progress while overlapping requests occupy the bulk response budget. The [original reservation probe](../../docs/decisions/0010-response-admission.md) sent tiny successful replies. This run found an additional failure in an ordinary ASP.NET Core text response.

Run the following command at the repository root on Linux with procfs and the [pinned toolchain](../../README.md#run-all-development-checks).

```bash
dotnet build tools/compatibility -c Release -p:UseSharedCompilation=false
CHECK_REPORT=1 DOCUMENT_PRESSURE=1 bash experiments/documents/run.sh
```

The first command builds the local inspector. The optional `CHECK_REPORT` switch compares the published compatibility report against it. This pressure run uses the same [application](Documents.cs), ticket verifier, gateway, SQLite storage and analyzer as the [document workflow](README.md). Kestrel seeds one document. Each measured Worker is a fresh local process. The build compares the Kestrel and Worker application DLLs before trimming. [Pressure.cs](Pressure.cs) adds authenticated loopback probes to the disposable Worker launcher only. Never deploy that launcher. The normal workflow runs separately without these routes.

## The six-byte request

At 15 MiB in held response reservations, both accounts could upload a valid 1,024-byte multipart document but initially received an empty 503 when reading it back. The pinned [ASP.NET Core UTF-8 writer](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Http.Abstractions/src/Extensions/HttpResponseWritingExtensions.cs#L90-L120) asks for at least six bytes after each segment, including the last. At 1,019 bytes, only five bytes remained in the buffer. The adapter tried to grow a 1,024-byte buffer to 2,048 bytes. That allocation exceeded the bulk allowance even though the framework would write nothing further.

The [writer](../../src/EdgeBridge.AspNetCore/BufferedWriter.cs) can now reserve a small, charged temporary segment under pressure and defer the growth decision to `Advance`. The user-visible limits stay the same. A real commitment above the small-response boundary must still obtain bulk capacity.

| Response at full bulk pressure | Prior writer | Updated writer |
| --- | --- | --- |
| 1,018-byte document via Results.Text | 200 | 200 |
| 1,019-byte document via Results.Text | 503 | 200 |
| 1,024-byte document via Results.Text | 503 | 200 |
| 1,024 bytes in one direct BodyWriter reservation | 200 | 200 |
| 1,025-byte synthetic Results.Text | 503 | 503 |
| 256 KiB after a committed one-byte prefix | 503 | 503 |

A second test after pressure drains sends 262,144, 262,145 and 262,144 bytes through `Results.Text`. The same final hint at the exact 256 KiB body limit previously faulted the writer even without contention. The earlier Worker returned 500 for all three calls. The updated Worker returns 200, an empty 500 for one real byte over the limit, then 200. It validates every byte of both successful replies. The per-response fault is distinct from aggregate admission rejection.

Both modes reproduced every row. One account used repeated two-byte characters with an ASCII suffix where needed. The other added a one-byte prefix shifting two-byte characters across nominal segment boundaries and a four-byte scalar at the end. Successful reads required identical text and ETag. The 1,025-byte response comes from a separate test route because the application keeps its 1,024-byte document limit.

The [earlier run](pressure-before.jsonl) used the [original writer](https://github.com/Gabsch/EdgeBridge/blob/641e00adfaad182412e6a180734776a7604ff7ba/src/EdgeBridge.AspNetCore/BufferedWriter.cs) and its matching budget. After observing the failure, a disposable driver checked for the four extra empty 503s and two extra empty 500s per mode to record the full baseline. The [checked-in driver](pressure.mjs) requires all six reads to succeed. Its [updated run](pressure.jsonl) allows exactly eight expected denials per mode, down from twelve. The two independent builds have distinct artifact hashes.

## What overlaps

1. Hold twelve authenticated requests behind a barrier. Each touches a 64 KiB input copy and holds a 256 KiB response array and 768 KiB scratch segment. Alternate accounts and validate distinct byte markers before and after the wait.
2. While the analyzer delays headers, finish a 64 KiB upload with a 256 KiB response and the other account's analysis. Require the upstream socket to close at the cancellation deadline and a successful follow-up analysis.
3. Admit three more holders. Verify exactly 15 MiB of current body and scratch reservations and 960 KiB of retained application input copies. During a delayed analyzer body, require sibling success, another observed upstream abort and an empty overload response. Seven attempts in total try to grow the prefixed response, including six during concurrent read, 401 and 403 probes. Denials must suppress the prefix and all application headers checked by the driver.
4. While saturated, run the direct writer control, the larger text control and six real multipart upload, read and conditional delete sequences. Verify the budget after each pair. The two accounts use the same path with distinct content.
5. Release all fifteen holders. Each returns its own byte. Verify the 256 KiB and 1,025-byte replies recover. Check current reservations, abandoned bytes and active upstream requests return to zero.
6. Run the separate text limit sequence. At the final scope check, the diagnostic request itself is active. Each of the 88 previous requests contributed one log event and one disposal, including denials without scope headers.

## Separate measurements

Debian 13 x64, SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. One corrected run per mode. The normal System.Private.Xml IL2104 warning remains.

| Corrected run | workerd | workerd with Node compatibility |
| --- | ---: | ---: |
| Peak response charge in bytes | 15,744,620 | 15,737,184 |
| Peak scratch charge in bytes | 11,796,486 | 11,796,486 |
| Live / abandoned charge after drain in bytes | 0 / 0 | 0 / 0 |
| Managed memory warm / contended in MiB | 6.43 / 29.89 | 6.43 / 30.02 |
| Managed memory after drain / after forced collection in MiB | 31.35 / 6.45 | 31.48 / 6.57 |
| Process RSS warm / high-water mark in MiB | 238.66 / 280.91 | 247.12 / 289.84 |

The 16 MiB ceiling covers [response reservations](../../docs/decisions/0010-response-admission.md) including a projected transfer cost. Category peaks can occur at different times. The live counters are sampled before the diagnostic writes its own reply. `GC.GetTotalMemory(false)` estimates managed bytes and may include unreachable objects. The driver requests one collection only after recovery, before the final text limit sequence. That diagnostic does not establish a steady state or justify forced collection in a real application.

The Linux `VmRSS` and `VmHWM` readings cover the whole local application workerd process, including V8, WebAssembly and co-located gateways. Separate verifier, driver and storage processes are excluded. Process RSS stayed high after collection. These overlapping measurements cannot be added together, used as hosted isolate memory or used to select a safe production concurrency limit. Independent Workers and private Sites still need separate evidence.
