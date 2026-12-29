# Request lifecycle on Mono

This [#26](https://github.com/Gabsch/EdgeBridge/issues/26) experiment separates request setup from routing, generated JSON, callbacks and a service binding. Run on Linux x64 with the [repository toolchain](../../README.md#run-all-development-checks), procfs and getconf.

```bash
bash experiments/lifecycle/run.sh
```

[The consumer harness](../consumer.sh) copies the SDK to a temporary directory. [instrument.py](instrument.py) inserts counters there before packing, failing if the measured locations have changed. [Probe.cs](Probe.cs) is a test launcher. One publish supplies all 22 runs. The driver validates every module hash, sets a stage once at startup in a loopback wrapper and uses the shipping scheduler. No running application changes mode.

For first-use timings, see the [first-dispatch experiment](first.md). It reuses these application paths and tests routing and serialization alternatives separately from the warm allocation samples.

## Comparisons

* **minimal** runs a tiny IHttpApplication directly on FetchServer features. **terminal** runs the same raw handler as terminal middleware on the empty ASP.NET Core builder. **routing** routes that handler through MapGet. These stages format only the ten-character alphanumeric test keys.
* **ok** routes to Results.Ok using the template's generated Greeting contract. **diagnostics** adds a DiagnosticListener subscriber counting framework events. **callbacks** instead registers one OnStarting and one OnCompleted callback. **disposal** resolves callback state as a scoped IAsyncDisposable, checks callback order and yields once during teardown.
* **binding** adds a real local ORIGIN service binding to a second Worker. It changes TraceIdentifier, yields, resolves IWorkerOrigin twice, requires the same scoped instance and verifies the returned key before writing the result.
* **-eager** uses the SDK's early origin resolution. Other ASP.NET Core stages defer origin resolution. Both variants wrap the framework scope factory before entering the test application. The lazy version captures the initial invocation ID, binds it to a scoped identity on first scope creation and resolves the origin from that identity. It assumes the pinned DefaultHttpContext and a scope created after the wrapper runs. No ambient owner, context pooling or production registration change is involved.

## Protocol

Each row starts a fresh workerd process, times one initial GET including connection and startup, warms up eight times and measures 128 serial requests. The second mode reverses stage order. Client milliseconds cover Node fetch through the final byte, with nearest-rank percentiles. cpuUs is the mean workerd process CPU delta from Linux procfs over those 128 requests, including background work. The counter resolution was 10 ms per tick for the whole batch. Instrumentation and the wrapper still cost time. One first use per stage and mode, a shared machine and concurrent build activity make timing comparisons exploratory.

A separate 32-request serial batch enables precise GC.GetTotalAllocatedBytes sampling. perRequest contains rounded mean managed bytes from wire decode through encoding (managed), request header validation and copying (headers), stream, lifetime and response setup (buffers), feature creation (features), context creation (context), application processing (application), scope factory creation of a scope (scopeBytes), response headers and body copy (snapshot), completion callbacks and body release (finish), and context disposal (dispose). These intervals can overlap. scopeBytes excludes service resolution and teardown. No subtraction isolates the whole cost of DI. The other perRequest values count fields, scopes, objects, events and calls. These figures exclude JavaScript allocations and do not measure retained memory.

Each stage then issues eight concurrent requests with distinct keys and one recovery request. Binding peers wait 15 ms in the second Worker during this control only. peak counts dispatcher owners. peer counts the most other managed owners observed at completion, which must be positive for the binding stages. Every successful response requires HTTP 200, the JSON content type with UTF-8 charset, and exactly the same expected 30 bytes for the same key. Callback stages deliberately fail one completion per wave and require an empty 500 with no content type, intact siblings and complete async disposal where registered. Every checkpoint requires zero active managed requests and zero live response reservations. Allocation intervals from overlapping calls are excluded.

## Local observation, 29 December 2026

[Results](local.jsonl) cover the [#60 source](https://github.com/Gabsch/EdgeBridge/tree/641e00adfaad182412e6a180734776a7604ff7ba) with the temporary instrumentation above and the harness exposing its child PID. Debian 13 Linux x64, SDK 10.0.405, Mono and ASP.NET Core 10.0.16, local SDK 0.4.0-alpha.2, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. The manifest used compatibility date 2026-01-01, new_module_registry and enable_request_signal. The second mode added nodejs_compat. The measured manifest SHA-256 was `8f8e46310aeeda937dc8f448f737d82a0ccb3e1a6b0629567be3cd9bdcf3c40a`. Rebuilding in a new directory can change it.

The table reports mean managed bytes per serial sample. The final two columns count request scopes and RequestOrigin instances per request.

| Stage | workerd | + Node | Scopes | Origins |
| --- | ---: | ---: | ---: | ---: |
| minimal | 4,655 | 4,655 | 0 | 0 |
| terminal-eager | 5,751 | 5,751 | 1 | 1 |
| terminal | 4,927 | 4,927 | 0 | 0 |
| routing | 5,318 | 5,318 | 0 | 0 |
| ok-eager | 6,172 | 6,172 | 1 | 1 |
| ok | 6,172 | 6,172 | 1 | 0 |
| diagnostics | 6,478 | 6,478 | 1 | 0 |
| callbacks | 6,508 | 6,508 | 1 | 0 |
| disposal | 8,461 | 8,461 | 1 | 0 |
| binding-eager | 10,266 | 10,263 | 1 | 1 |
| binding | 10,528 | 10,531 | 1 | 1 |

Across 3,916 application requests the eight deliberate completion failures exposed no partial response. All 1,068 scoped asynchronous cleanups ran. All four binding runs saw seven other managed owners during at least one completion. These are local overlap and recovery checks. They do not establish hosting support or safety for pooling.

The scope factory's CreateScope call accounted for 72 bytes when used. The terminal handler avoided a scope and 824 bytes with lazy origin resolution. Results.Ok still created a scope and allocated the same total, while the binding used 262 to 268 additional bytes with the lazy identity. In the generated-result path, adding both callbacks including their state cost 336 bytes per request. Resolving their state as an asynchronous scoped disposable added 1,953 bytes including continuations. Five diagnostics events per request added 306 bytes relative to the generated-result stage. The header path handled seven fields and the response snapshot one field plus a 30-byte body.

**Decision.** Keep eager origin resolution in the SDK. This lazy strategy helps the raw terminal path alone among the three paired comparisons. Timing was noisy, and binding medians reversed between configurations. The scope and callback controls offer a baseline for further trials. Any replacement must also handle earlier scope creation, host policies and alternate factories while preserving ownership and disposal.
