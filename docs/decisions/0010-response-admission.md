# 0010. Bound aggregate response reservations

**Decision, 28 December 2026.** Give the SDK and maintained sample a shared, nonblocking limit for response buffers. Each launcher creates one FetchServer per isolate. The existing per-message caps and 64-owner limit still apply.

## Why measure capacity

The [initial experiment](https://github.com/Gabsch/EdgeBridge/issues/28) touched 256 KiB of body space and 768 KiB of scratch per request, then committed one byte. Both local Worker modes held 4, 16, 32 and 64 MiB with 4, 16, 32 and 64 simultaneous handlers. The one-byte replies made wire size a poor indicator of live reservations.

The prototype keeps the 16 MiB test point as its ceiling, a quarter of the demonstrated two-array peak. One MiB is reserved for allocations of at most 1,024 body bytes and their corresponding snapshots and transfers. This leaves 15 whole maximum body/scratch pairs. Even 64 one-KiB bodies plus their snapshots, projected transfers and one prior growth array each fit in the reserved MiB. This is a progress allowance for small allocations. It cannot guarantee admission for arbitrary middleware, large hints or a saturated owner count.

These defaults were selected for local qualification. They are **not a hosted safety threshold**. The counters exclude uploads, headers, outgoing HTTP exchanges, application memory, hidden serialization buffers, garbage awaiting collection, Mono and V8. Measure the combined workload on each target before release. Multiple servers in another host must share one ResponseBufferBudget explicitly if they need one limit.

## Ownership and failure

- [ResponseBufferBudget](../../src/EdgeBridge.AspNetCore/ResponseBufferBudget.cs) admits the entire requested capacity with an atomic compare-and-exchange. A writer never waits for a sibling to return storage. Current and high-water counters track body, scratch, snapshot and transfer separately. Category peaks need not coincide.
- Charge the replacement body before copying. Return the prior capacity only after the swap. Release temporary storage at replacement, Advance or completion. The previous cross-request spare has been removed. No spare survives the writer.
- The snapshot and live body overlap through completion callbacks. The original DispatchAsync hands the snapshot to its caller. The Worker uses DispatchForTransferAsync and retains its reservation through managed serialization, interop, JSON parsing and Fetch response construction. Its finally block calls ReleaseTransfer even on failure. The projected transfer charge for n bytes is two UTF-16 Base64 payloads plus the decoded body, or 16 × ceil(n / 3) + n. This is an accounting convention.
- Aggregate pressure faults the writer and produces an empty 503 without application headers. Catching the writer exception cannot expose partial output. Existing single-response overflow behavior is unchanged. Application exceptions and cancellation still run normal cleanup.
- A non-draining owner can leave application references behind. Retirement closes admission to new requests. Outstanding capacity on an abandoned lease remains charged to Live and is also reported as Abandoned. Already-admitted siblings cannot borrow it. Discarding the runtime is the final reclamation boundary.

## Segment hints at the boundary

The [protected document experiment](../../experiments/documents/pressure.md) found that the framework UTF-8 writer can request six more bytes after its final segment. When a producer requests space beyond the committed limit, a configured reservation allowance lets it borrow a charged scratch span. This applies even when no more bytes can be committed. `Advance` checks the actual byte count. One byte over the limit still faults the response.

Body growth up to 1 KiB stops at that boundary, even when doubling an odd capacity would overshoot. If the next small hint would cross the boundary and the bulk budget appears full, use charged scratch until the producer commits. This observation is advisory. Each allocation still requires atomic admission, and competing allocations can change the outcome.

## Reproduce

From the repository root with the pinned tools, run the following checks.

```bash
dotnet run --project tests/http-server/HttpServer.csproj -c Release
node --test tests/http/transfer.test.mjs
bash experiments/hosting/run.sh "$PWD" buffers
```

The [native checks](../../tests/http-server/AggregateTests.cs) exercise simultaneous resize, replacement, commit, snapshots, transfer pressure, cancellation, abort, completion exceptions and terminal retirement. The JavaScript checks include failed lifetime registration and failed encoding. The [Worker fixture](../../experiments/hosting/Buffers.cs) saturates the bulk allowance inside a freshly packaged SDK consumer. All 15 holders must remain live while 24 small requests succeed and 24 larger requests return empty 503s despite a caught exception. It then verifies each holder's exact byte and a full 256 KiB recovery response.

The [local run](../../experiments/hosting/verified-buffers.jsonl) on Linux x86-64, .NET SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12 passed both Worker modes. Peak accounted bytes were 15,729,268 in both processes. Each ended with zero live and abandoned bytes. The workload checks reservations, independent of RSS or garbage collection timing.
