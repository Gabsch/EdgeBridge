# Service-binding request isolation

Run `node "$root/tests/request-isolation/run.mjs"` from the directory of a
built `samples/Worker`, after the compatibility build has assembled its
`dist/server/` modules. Set `WORKERD` to an absolute executable path.
The harness copies the published modules into a temporary directory, marks
the Mono binary as precompiled WebAssembly and starts each configuration
in a new process. No managed or JavaScript sources are rewritten.

Each workerd process creates three services. The driver calls the sample API,
the API opens and reads a response through its ORIGIN binding, and the origin
also exposes test-only barriers to the driver. This is local service-binding
I/O. The test never opens a listener or calls an external service.

## Four runs per compatibility configuration

All four modes exercise the same compiled application, ASP.NET Core assemblies
and Mono binary. The harness runs each with and without `nodejs_compat`, with
the new module registry and request signals enabled in both configurations.

| Mode | Entry and scheduler | Required observation |
| --- | --- | --- |
| `burst` | Unwrapped default export of the built `index.js` | Two waves of 16 simultaneous requests plus one recovery request. All 33 responses and scope lifetimes match. |
| `owner` | Factory with observation only. The default driver calls synchronous managed `Start` and `Tick` exports with an invocation-specific synchronization context. | For each pair, B enqueues its read during B's own turn. No scheduling intervention. |
| `mono` | Test-only driver using asynchronous `Dispatch` and the private Mono background executor. | For each pair, A advances B's continuation until B enqueues a read. B still executes its own I/O. |
| `public` | Same test-only asynchronous driver, with the private pump disabled. | Either a full pass with no manually pumped reads, or the precise stall before host I/O described below. |

The default export has no wrapper, hooks or scheduling options. Both burst
waves reuse the same input keys. Distinct arrival numbers in the origin
responses make stale payloads visible.

## Controlled overlap

The factory-based suites trace opaque invocation IDs. The driver waits for
A to reach the origin, completes B and then releases A. The second pair
deliberately uses identical inputs. The origin distinguishes those requests
by arrival order, independent of the invocation IDs. A third pair releases A
with an upstream 503 and expects the API to return 502. A throwing completion
callback exercises the 500 path. Recovery calls follow each scenario.

Both legacy comparisons complete the first call without a private tick. This
keeps their warm-up identical. Only the `mono` comparison then enables the
executor and withholds B's pump until B queues its read. A second source
of ticks would race the private executor and could enqueue a read outside
either manual turn. The `mono` fixture gates the pinned runtime's module-local
`safeSetTimeout` callbacks with zero delay after warm-up. It checks at
delivery because a tick can already be queued. This comparison uses no
other zero-delay SDK operations. Worker timers, the application and the
other three modes remain unchanged. The runner asserts the actual identity on that enqueue in both the `owner` and
`mono` runs. The test requires a correct read, payload, scope and disposal
even when the comparison deliberately shifts the continuation to A's stack.

A full controlled pass covers 12 dispatches, including 10 successful I/O
responses, one upstream failure and one completion exception. Creation and
disposal records must match exactly, with no pending active, queued, running
or managed work at the end. The scope header is expected for every request
except the completion exception, which can discard the response.

## Public scheduling comparison

The `public` comparison leaves the SDK's natural timers alone and never calls
the legacy private pump. On the pinned runtime, timer delivery around the
end of warm-up can vary. A full pass requires all 12 dispatches, all scope
and cleanup checks, zero manual ticks and every read queued outside a
manual turn. The runner records that outcome as `pass`.

The only accepted `timeout` follows a fully drained request. This stall
appeared at dispatch 2 in the original comparison. CI later stopped after
nine completed requests. Local replays reproduced the same event sequence
at dispatches 10 and 11. An ordinal cannot identify the failure reliably.

Every previous response must match. Verify all corresponding open and read
events and exact origin counts, including the duplicate key and failed
origin. The last completed request must leave zero active, queued, running
and managed work. The next invocation must be alone and produce exactly
start, dispatch, timeout, retire and finish, with no I/O. Require one
remaining managed request, disposal of every earlier scope, an empty 504
and a rejected 503 retry. Startup failure, a stall after open or a timeout
while a sibling is active still fails. Neither production mode may time out.

The two legacy drivers allow 3 seconds per request to accommodate cold
startup. The origin barrier allows 6,000 wait turns to outlast the deadline
and one-second grace period. No runtime deadline was changed.

Every process has a separate 30-second upper bound. Process duration includes
launch and fixture overhead and is unsuitable for latency comparisons.
Each configuration emits a machine-readable `REQUEST_ISOLATION=` line.
