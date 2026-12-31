# Cloudflare execution boundaries for EdgeBridge #47

**31 December 2026 · Direct Workers documentation and private #72 evidence.** The original reader build used compatibility date 2026-01-01. These conclusions do not qualify ChatGPT Sites.

## Why the nested burst remains open

[Loopback exports](https://developers.cloudflare.com/workers/runtime-apis/context/#exports) expose a WorkerEntrypoint as a service binding. Under the [published invocation limit](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#limits), the planned nested wave fits even when counting the scheduled caller, the app entry, 15 loopback steps and 14 dependency calls individually. That gives 31 potential entries against 32. The first six valid steps and five explicit CPU failures provide no evidence for a call-count diagnosis.

**The numeric CPU limit remains unknown.** The five failed app events reported 147, 50, 50, 50 and 49 ms. The same phase had already returned valid results at 1,554, 172, 99, 109, 64 and 202 ms. Instance markers are absent on failed responses. Four more failed calls have no app event. A successful scheduled handler means the harness returned its report, even when children failed.

| Question | What the provider establishes |
| --- | --- |
| Which CPU limit applied? | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time) list 10 ms for Free and a 30-second Paid default for HTTP and Cron intervals under an hour. Version defaults depend on the plan at upload. Isolates can tolerate occasional overruns. The archived trial lacks an effective limit. The [historical 50 ms rule](https://developers.cloudflare.com/workers/platform/pricing/) concerns old Bundled migrations. This independent experiment used new Workers. |
| Can we add up CPU? | [Standard billing](https://developers.cloudflare.com/workers/platform/pricing/#service-bindings) combines CPU across A and B on a service call and counts the initial request once. This does not establish a shared cutoff for loopback calls. Missing events preclude total accounting. |
| Could logs be missing? | [Live logs](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/) can sample high-volume traffic, with a warning. The saved evidence cannot identify why app events are missing. Six verified steps also lacked app events. |
| Can local workerd prove the cause? | [Wrangler limits](https://developers.cloudflare.com/workers/wrangler/configuration/#limits) apply on deployment. Local runs can validate the application, workload and counters. They cannot establish the provider's CPU enforcement. |

## Follow-up to #72

See [this run](hosted/README.md) for the shorter comparisons. No numeric CPU limit was available to the experiment. Keep first use, body shape and reader policy separate. The mixed wave here started at managed dispatch 17 instead of 1 in the earlier run.

A future [cross-Worker trace](https://developers.cloudflare.com/changelog/post/2026-05-07-automatic-tracing-across-do-and-worker-subrequests/) would need to establish loopback coverage on one operation. Stored traces introduce independent [retention and cost](https://developers.cloudflare.com/workers/observability/traces/). This experiment used live observation.

## Durable wakeups

[Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/) describe an alarm handler's default 30 seconds of active CPU and 15 minutes wall time. A separate C# Worker called by the object still needs its own qualification. Distinguish three causes of repeated work.

* [Stub transport retries](https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/) can replay eligible failed calls with the same request identity. HTTP 503 responses are excluded.
* [Alarm delivery](https://developers.cloudflare.com/durable-objects/api/alarms/) is at least once. An uncaught failure of the latest alarm can trigger up to six retries. Record `isRetry` and `retryCount`.
* A new application wake after an ambiguous acknowledgement issues another operation attempt. Use the same logical operation ID to recover its receipt. A successful transport request alone cannot tell the coordinator whether a previous effect committed.

The [local expiry experiment](expiry/README.md) shows why cleanup needs its own acceptance test. [SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#deleteall) changed alarm deletion on 24 February 2026. A replacement job on the pinned date can observe an earlier job's wake.
