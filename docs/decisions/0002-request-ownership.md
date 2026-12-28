# 0002. Let each Worker invocation advance its own managed request

**Status** Experimental, 27 December 2026. Applies to the shared API sample on single-threaded Mono WebAssembly.

## What failed

When two HTTP requests share Mono, an isolate-wide call to `_mono_background_exec()` can advance either request. In the [original experiment](../../tests/isolation/README.md), request A advanced B. B had its own ASP.NET Core scope and the correct input, yet workerd rejected a read of B's response stream from A's invocation. The original, intentionally failing control remains in the suite.

The current sample also reproduces a scheduling problem independently of the stream problem. With an asynchronous `[JSExport]` returning a task, the first request can finish and the next request can stall before its first origin call. Yielding the Worker event loop alone left one managed request outstanding. An earlier [trace](../../evidence/early-failure.txt) records a host hang. The new comparison has a deadline and checks the exact stage and retained scope instead of awaiting the platform hang detector. The symptoms alone do not identify a cause inside Mono.

## Decision

Use an invocation-specific [managed scheduler](../../src/EdgeBridge.Runtime.Mono/RequestScheduler.cs) and a bounded [JavaScript dispatcher](../../src/EdgeBridge.Runtime.Mono/dispatch.mjs).

1. The Worker creates a random invocation ID. Two requests with the same URL still have separate identities. The `ORIGIN` service, abort controller and open response stay inside the originating invocation.
2. `Start(id, wire)` installs a request-local `SynchronizationContext`, starts the ASP.NET Core task and restores the previous context. The server exposes the ID and cancellation token through request features. Worker middleware binds the ID to a scoped implementation of the application's asynchronous dependency.
3. The owner calls `Tick(id)` after yielding to workerd. A tick executes up to 16 posted callbacks, restoring the previous context after each. The task stays in managed code. A null result means pending, a JSON string carries a completed reply, and an empty string indicates a fatal scheduler failure. A faulted request propagates after cleanup.
4. Either JS import can only enqueue a command. The matching invocation executes the origin fetch or the later body read. The loop can advance other continuations while the origin is blocked. The queue also protects the comparison driver when the old executor advances a foreign continuation.
5. The host tracks queued and running operations separately. It stops admitting commands on cancellation, signals `HttpContext.RequestAborted`, aborts the origin and drains managed cleanup. A late outcome cannot fulfill a later request. The server runs all completion callbacks in reverse order even if one fails, including the callback that disposes the DI scope.

The default launcher uses public synchronization and JS interop APIs. No EdgeBridge call to the private Mono background executor is needed on this path. The [loader decision](0003-loader-and-startup.md) records the remaining precompiled module adapter. This is a local integration result for a pinned runtime.

## Limits and failure behavior

- One isolate admits 64 active invocations by default. Each has one sequential host command slot. The sample deliberately rejects parallel imports for one request. These are engineering limits for the experiment.
- Shared bootstrap has a separate deadline and lifetime. Canceling a waiting request releases its slot. A surviving request can finish initialization. The disconnect test gates preflight before creation of Mono.
- Each request has a 10-second deadline and 1 second for cancellation cleanup by default. The disconnected caller has no HTTP response to read. Internally cancellation is recorded as 499. A deadline yields 504. Fatal or undrained work retires the dispatcher, which returns 503 to new requests. A fresh isolate is needed. The program cannot force a provider recycle or interrupt synchronous code.
- The scheduler covers continuations that capture its context. Thread-pool work, arbitrary `ConfigureAwait(false)` chains, parallel or detached tasks, general outbound clients and streaming to a caller remain outside the tested contract. The sample uses [bounded request and response buffers](0004-bounded-http.md). The separate test-origin response is read as text.
- The owner loop polls with `scheduler.wait(1)`. The checks establish ownership and cleanup for these paths. CPU cost, fairness, provider limits and throughput need independent measurement.

The [guarded dispatch decision](0007-guarded-dispatch.md) records the opt-in first tick, cancellation control and sustained orders comparison.

## Reproduction

Run `bash tests/compatibility/run.sh` after installing the pinned workerd as described in the [README](../../README.md). Run `bash eng/verify.sh` for the older failing control as well. The local environment uses Linux x64, SDK 10.0.405, .NET and ASP.NET Core 10.0.16, Node 24.24.0, workerd 1.20261217.1 and V8 16.0.141.12. The ownership suites set compatibility date 2026-01-01 and explicitly enable `new_module_registry` and `enable_request_signal`, with and without `nodejs_compat`.

| Per configuration | Required result |
| --- | --- |
| [Default export](../../tests/request-isolation/README.md) | Two waves of 16 simultaneous requests and one recovery. 33 distinct scopes and 33 disposals. |
| Owner scheduler | Three controlled overlaps, including identical inputs and an upstream fault. B enqueues its read on B's turn. A completion callback throws and the next call succeeds. 12 creations, 12 disposals and zero tracked work. |
| Legacy scheduler with the private call | A advances B. The owner queue handles both operations in the correct invocation. Same 12 successful lifecycle checks. |
| Legacy asynchronous export with event-loop waits alone | Natural SDK timers can complete a full, drained run without manual ticks. A later request can also stall before its first origin call after all earlier requests drain. The diagnostic requires exactly one undrained final scope, retirement and a rejected retry. The fixture checks the exact outcome in a separate process. |
| [Live loopback sockets](../../tests/disconnect/README.md) | TCP resets during shared preflight, before origin headers and during an active response read. The two interrupted handlers observe cancellation. An overlapping origin request survives cancellation of its neighbor. Six distinct scopes are disposed once. Successful recovery and zero tracked work. |

Revisit the scheduler when the runtime, loader, compatibility flags or async workload change. Keep API compatibility, resource budgets and the separately authorized deployment checks independent. The earlier hosted observation used the original lab.
