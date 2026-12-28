# Local compatibility experiments

## Check request timers on the current SDK

From the repository root, run `TIMER_VERIFY=1 bash experiments/hosting/run.sh "$PWD" timers`. This is the strict CI path. It requires successful managed delays and cancellation on Kestrel and both local workerd configurations, including overlap, a real TCP reset, recovery and both scheduler policies. A separate Worker deadline must interrupt the long delay and drain. See the [timer decision](../../docs/decisions/0008-managed-wakes.md).

The diagnostic runs below preserve the original comparison. Once EdgeBridge handles the two Mono callbacks, a successful run can show no matching host timer for the prime. The raw controls still show the independent dispatch deadlines. The strict check uses no artificial request hold.

## What we observed on the #27 merge

The [ordinary run](local.jsonl) used local loopback, Linux x86-64, .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12. The two Worker modes use compatibility date 2026-01-01, new_module_registry and enable_request_signal, with and without nodejs_compat. No hosted deployment was tested.

| Probe | Kestrel | workerd | workerd with nodejs_compat |
| --- | --- | --- | --- |
| Named client, 12 waves of 8 | 96 correct | 12 correct, 84 ownership errors | 13 correct, 83 ownership errors |
| Two-second client timeout | Canceled at 2,003 ms | Late success at 3,200 ms | Late success at 3,203 ms |
| TCP reset before headers and mid-body | Both origins closed early | Both closed early | Both closed early |
| Delay and CancelAfter after a disposed timer | Both returned 200 | Both hit 10 s host deadlines | Both hit 10 s host deadlines |

No successful reply crossed request bodies in this sample. Earlier runs saw 84 ownership errors in each mode. The varying count is a reason to compare outcomes under overlap. The application uses a standard named client and delegating handler. The [inventory sample](../../docs/decisions/0005-portable-inventory.md) routes host I/O through its owner and has a different contract. Do not rely on ordinary HttpClient under overlap or on its timeout until #29 and #35 are resolved.

All 180 inbound cases matched the expected outcomes across five listeners, including intentional rejections. Gzip JSON at 32,768 expanded bytes reached the handler. One more expanded byte returned 413. In the multipart fixture, 153 bytes of envelope left 65,383 bytes for the file. One extra byte exceeded the Worker's outer limit. Kestrel accepted that upload. The Worker admitted 33 of 36 requests per listener. Every admitted request finished its completion callback and disposed its scope. Explicit rewind spilled above its threshold and the tracked temporary file disappeared after completion. These tests cover synthetic inputs only. See #32 for remaining cases.

### A timer failure without any outbound HTTP

First confirm a 100 ms delay works. Complete an independent request that constructs and immediately disposes a timed CancellationTokenSource. Then try another 100 ms delay and a 100 ms CancelAfter. Health requests before, between and after those operations still succeed.

The [timer controls](timer-controls.jsonl) run in 22 fresh Worker processes, with two configurations per condition and one repeated condition. A disposable wrapper records JavaScript timer calls before loading Mono and shortens the host deadline to 2.5 seconds. Each row lists the observation on both configurations.

| Prime | Gap before next request | Hold prime open for 900 ms | JS wake for prime | Following delay and cancellation |
| --- | --- | --- | --- | --- |
| Health request | None | No | None | 200, 200 |
| 35 ms | None or 140 ms | No | No clear or callback observed | 504, 504 |
| 35 ms | None or 140 ms | Yes | Fired | 200, 200 |
| 350 ms | None | No | Cleared | 200, 200 |
| 900 ms | None or 650 ms | No | Cleared | 200, 200 |
| 900 ms | 850 or 1,050 ms | No | No clear or callback observed | 504, 504 |

At the 650 ms gap the next delay was due before the existing 900 ms wake. JavaScript cleared it at 660 and 661 ms and scheduled a new wake. At 850 ms the new delay was due later. The trace showed no replacement 100 ms wake and no callback from the previous request. This is consistent with the shared timer queue relying on a wake tied to a completed invocation. The trace cannot establish the exact internal cause or prove that every HttpClient failure shares it. Timing depends on host load.

Trace entries are operation, sequence number, requested delay and elapsed milliseconds. Return entries contain only a status. The hold and timer instrumentation live in the disposable experiment. An artificial hold would change resource use and cannot guarantee arbitrary application deadlines.

## Run locally

Use the [pinned Linux setup](../../README.md#run-all-development-checks). These experiments run against a disposable copy of the selected working tree, including uncommitted product changes. Use a clean checkout for each revision under comparison. Set WORKERD to the absolute binary path if it isn't installed under the checkout's eng directory.

```bash
bash experiments/hosting/run.sh "$PWD" all > results.jsonl
TIMER_CONTROL=1 bash experiments/hosting/run.sh "$PWD" timers > controls.jsonl
node experiments/hosting/report.mjs controls.jsonl
```

Run from the repository root. Omit the report argument to summarize the archived control run. Select `inbound`, `outbound`, or `timers` in place of `all` for one workload. The script packages the SDK from source in a temporary directory, scaffolds a fresh offline consumer and compares the pre-trim shared application DLL in Kestrel and Worker builds. It runs both pinned workerd configurations. All HTTP listeners and origin requests use loopback. The source copy stays local. The initial restore may need package access if the pinned dependencies are absent from the local cache.

Results appear as one JSON object per host and listener. A nonzero exit indicates build failure, an unexpected observation or a failed assertion. The script discards raw build and application logs. An exit code of zero can include known failures in the output. Review each row, particularly the outbound counts, retirement, timeout and timer deadlines. Counts vary with timing and scheduling. A synthetic 422 identifies an explicitly caught exception in the diagnostic application. No public project or real documents are required.

## Workloads

- **Inbound.** Gzip delivered as raw bytes, framework request decompression, endpoint metadata, required JSON model binding, multipart IFormFile and request rewind. Compare direct HTTP and Worker service-binding delivery. A 32,768-byte JSON cap should accept its exact size and produce 413 above it. A 65,536-byte transport cap includes the entire multipart envelope. A deliberately unauthenticated loopback form test disables antiforgery to isolate file binding. Real applications require their own protection. Each listener checks 36 requests, exact response values, scope disposal, completion callbacks and temporary file removal. The 422 probes catch read errors. The uncaught route and JSON binder must return 413 for excess expanded input.
- **Outbound.** The default IHttpClientFactory pipeline adds a delegating handler and calls one local origin using ResponseHeadersRead. The Worker maps globalOutbound to this loopback origin. Each wave starts eight fresh requests with unique expected bodies. Look for wrong success bodies, ownership exceptions, missed client timeouts, deadline errors or subsequent 503 responses. Set `WAVES=0` to skip overlap and isolate the timeout after one quick success. The default is 12 waves, with a maximum of 24. Set `SIMPLE_CLIENT=1` for the GetStringAsync variant. Wrong bodies fail the run. The counters distinguish correct responses, ownership and cancellation errors, host deadlines and unavailable workers. A retired worker skips the cancellation series. A timeout with `natural: true` means the delayed 3.2 s origin completed despite a 2 s client timeout. TCP reset cases run while the origin withholds headers or holds a partial body. Each reset follows an 80 ms hold from arrival at the origin. Both resets must close the origin response early and preserve neighboring and subsequent successes. The only destination is the synthetic loopback origin set by the launcher at startup.
- **Timers.** No outbound dependency. A completed request creates and immediately disposes a short CancellationTokenSource. The following requests test Task.Delay and CancelAfter using the unchanged host deadline. Ordinary health calls around the timed operations separate persistent timer loss from runtime retirement. Set `TIMER_CONTROL=1` for a disposable workerd-only comparison using a 2.5 s host deadline. The variant holds only the priming invocation open with `ctx.waitUntil(scheduler.wait(900))`. The control omits the hold. A second held run checks repeatability. The empty prime, longer primes and different gaps isolate due-time ordering. This is diagnostic only.

Synthetic probes measure the local pinned environment only. They make no claim about hosted service limits, supported HTTP clients or a production-ready timer implementation.
