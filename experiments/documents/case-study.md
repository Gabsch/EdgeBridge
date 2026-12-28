# First use in a private MCP consumer

A private application exercised a fictional document through an ASP.NET Core endpoint on ChatGPT Sites. The owner reported 4.3 seconds for one tool invocation. No correlated event or server duration was available for that call. The following measurements are independent observations. They cannot partition that historical interval.

The tool performs redaction, validation, proposal creation, application of a selection, mandatory review, approval and rejection of a stale revision in memory. All these checks passed, with one expected non-blocking warning. Its business path requires no model, database or remote analysis call. This is separate from the [protected document test](README.md) using the newer SDK and persistent services.

## Evidence at three boundaries

| Boundary | Observation in milliseconds | Interpretation |
| --- | --- | --- |
| Selected ChatGPT tool, six sequential calls with fresh challenges | 3,706 / 625 / 1,937 / 2,333 / 446 / 1,734 | Client wall time around each connector invocation. All scopes distinct, same application assembly, caller available. Isolate reuse unknown. |
| Private Site, alternate RPC route to the same managed handler | 2,066 first, then 180 / 110 / 149 / 109 | HTTP through body completion after connection setup, with no visitor identity. Two connections, including a reconnect before the 149 ms sample. Excludes the measuring environment's proxy and TLS setup. |
| Original modules on local workerd, tool first | 2,093 median first, 99 median repeat | Six fresh processes, four repeats per process. No discovery, no real caller. |
| Original modules on local workerd, discovery and listing first | 846 discovery, 24 listing, 1,346 first tool, 98 repeat | Medians on six different fresh processes. First use of the tool remains expensive after the host answers metadata requests. |

Use the same pinned revision throughout a comparison. The consumer predates PR #53. Its 13 server modules matched the saved manifest, SDK 10.0.405 and Mono 10.0.16. We checked the managed assembly ID against the live tool and validated each synthetic result. We retained only aggregate observations here. The private code, tool credentials, documents, challenges, identities and response payloads are excluded.

## How to repeat on another application

1. Measure the actual connector externally. Supply unique synthetic inputs and assert the results, caller expectations, build identity and distinct request scopes. Record invocation order. No reliable cold or warm label follows from the sequence alone.
2. Where an alternate route exists, verify it calls the same handler and carries no business data. Record connect time and full HTTP time separately. An alternate route may use different authentication, dispatch or isolate selection.
3. Validate a copy of every module against the deployment manifest. Start a new local workerd process per trial with the original compatibility settings, blocked outbound access and one loopback listener. Record listener startup separately. Alternate direct-first and discovery-first order across trials. Use the same RPC envelopes as the client. Include response consumption in the external timer and check the response after stopping it.
4. Repeat on a separate diagnostic copy. For one request at a time, place local timing marks at fetch, runtime load, managed entry, assembly export resolution, ASP.NET Core host start and ready, start of the managed request, delivery of the completed managed response and fetch return. Never log request or response content. Keep both sets of results, because instrumentation changes the workload.

Six diagnostic direct-first trials gave median wall time 1,947 ms. Runtime load through host readiness took 528 ms, including 112 ms for runtime load and 299 ms for ASP.NET Core startup. Managed request start through reply took 1,463 ms. On the next 24 calls the managed interval fell to 99 ms. After discovery and listing on six additional fresh processes the first tool still spent 1,148 ms in managed dispatch. The intervals include framework, first-use and application work. Individual medians need not sum to a representative request.

**Decision.** Measure first use inside the managed application before optimizing the loader. Do not warm a state-changing business operation. Keep discovery and business first-use costs visible separately. To attribute a specific hosted delay, capture a request-correlated platform duration, whether this isolate initialized the host, whether this was its first tool invocation, and connector start and finish. [Deployed Worker timers](https://developers.cloudflare.com/workers/runtime-apis/performance/) cannot measure synchronous CPU work reliably. Local measurements cannot be subtracted from a hosted total to calculate connector overhead.

The full authenticated workflow on independent Workers and private Sites remains open. This consumer only proves execution of the in-memory workflow and caller availability on the selected plugin.
