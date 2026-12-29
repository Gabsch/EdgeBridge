# Which app owns the connection?

Local experiment for [#81](https://github.com/Gabsch/EdgeBridge/issues/81), 29 December 2026. **Two Durable Object addresses reached one SignalR connection manager.** With both addresses routed into one ASP.NET Core app, west successfully started and deleted a disposable connection negotiated in east. Separating the service containers changed both west responses to 404. East could still use the same token.

This is a test of ownership in one local workerd module. Use synthetic traffic on loopback only. No package, public endpoint, SDK runtime, application source or deployment settings change.

## Reproduce

Follow the [Interactive Server prerequisites](../interactive/README.md#reproduce) for Linux x64, the repository toolchain, Playwright and Chromium. Run from the repository root with the same `NODE_PATH` and optional `RAZOR_CHROMIUM`.

```bash
NODE_PATH="$lab/node_modules" bash experiments/interactive/run.sh --affinity
```

The existing runner verifies the original Microsoft counter, license, browser asset package and client hashes. It builds Kestrel and the Worker and compares their pre-trim RazorProbe.Api DLLs. Only the Worker launcher changes. The affinity command runs four disposable loopback workerd processes. Use [the original run](../interactive/README.md) with `--controls` for Kestrel, the regular Worker, the single-app object and process-replacement baselines. This run used cached copies of the three download inputs with the same hash checks.

[Recorded output](local.jsonl) used local 0.4.0-alpha.2 packages, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, trimmed browser-wasm interpreter with JSON reflection and the same five framework roots, workerd 2026-12-17, V8 16.0.141.12, Node 24.24.0, Playwright 1.62.1 and Chromium 149.0.7827.0. The browser has WebAssembly disabled. The driver requires SignalR negotiation, POST, long polls, render batches and DOM changes. Outbound Worker traffic goes to a deny service. The browser can only fetch the selected loopback origin and the original test paths.

## What was measured

| Mode | Observation |
| --- | --- |
| Per object | Constructing `createWorker()` in each incarnation hit the precise managed `WorkerHost is already configured.` exception. West returned 503 twice while east remained healthy. The second factory call did not yield an independent managed host in this configuration. |
| Shared | Separate object incarnations, same module, managed static stamp and DI singleton. A throwaway east negotiation let west poll (200) and delete (202). No circuit was attached to this control. |
| Split | Separate service containers and app discriminators. West poll and DELETE both returned 404 for a fresh east negotiation. East then polled it successfully. Four genuinely interactive browser contexts, two in each partition, each rejected a poll through the opposite partition with 404. All four continued to render. |
| Split, lifecycle | Each context had its own connection token and scoped identity. The two counters in each browser reached 1, 2, 3 and 4 respectively. Each app observed two opens and two closes. A west resume opened a fresh scope, restored the marked 2 alongside an ordinary counter of 0, advanced to 3 and closed. An east resume routed to west negotiated there but returned false. Both apps observed five opens, five closes and eleven scoped increments through their shared static counters. Their DI counters remained separate at 2/2 and 3/3. |
| Admission | A separate variant capped each object's outstanding long-poll GETs at two. Two real east clients held both slots. A third, already negotiated, east poll returned 429 before managed dispatch. West accepted a poll. Pausing an east client let the rejected token retry successfully. This bounds concurrent GETs only. Negotiation, POST, circuits and memory need independent limits. |

### Ownership

* **Object.** [The entry](partition.mjs) maps two fresh synthetic bearer grants to two fixed names. Missing and unknown grants return 401. A forged internal slot header returns 403. The front Worker removes the bearer. The handler derives its slot from the platform's object ID before dispatching to Mono. The grants are test capabilities with no user identity, rotation or tenant claims. Do not copy this as production authorization.
* **Module.** The object handler invokes the packaged Worker in its own fetch. The JS module stamp, static managed stamp, static counters, runtime and outer FetchServer remain shared. Host-level deadlines and byte budgets still apply. A separate application per user would also grow the service graph with the user count.
* **Application.** [The experimental launcher](Worker.cs) creates exactly two child ASP.NET Core apps through the public IServer and IHttpApplication contracts. Both are built even for the shared control, which sends both slots to the first app. Each has its own Microsoft SignalR and Blazor services and Data Protection application name over a single disposable test key. The experiment establishes the routing outcome, without identifying a specific cryptographic failure for the rejected resume.
* **Request.** The child gets a fresh context and service scope around the existing seven FetchServer transport features. Its completion callback releases the context after child callbacks. Every sampled diagnostics request must have a distinct scope. At drain, both apps must report zero polls and one more entered request than disposed requests, accounting for the measurement itself.
* **Circuit.** Microsoft controls the connection registry, component renderer and persistent state. The [existing hub lifetime adapter](../hubs/ConnectionOwner.cs) is still experimental. No new ownership of request-bound I/O or background work follows from a separate service provider.

### An object restart can leave an old connection reachable

The harness negotiates a fresh connection, calls `ctx.abort()` on east and verifies a changed incarnation stamp with the **same module**. The abort response alone proves nothing. In shared mode the replacement still observed the original managed stamp and singleton and successfully started the old poll. In split mode an explicit module-local guard remembers the original incarnation per slot. A replacement receives 503 before dispatch for both diagnostics and the old poll. West still responds. The guard intentionally leaves east unavailable until module replacement. It has no durable epoch, teardown or recovery protocol. Separate DI containers by themselves offer no reincarnation guarantee.

This forced restart differs from idle eviction and full process loss. The [process-loss baseline](../interactive/README.md#findings-and-falsification) separately checks stale polls and coordinated recovery. An unannounced lost circuit has no equivalent recovery guarantee here.

## How to read the numbers

The JSONL records loopback wall time for the first diagnostics request after the socket is ready, first access through the other object and the median of twelve alternating diagnostics calls. The first request includes both child app starts. Linux `VmHWM` is peak RSS of the whole workerd process during that trial. Workloads differ. These samples cannot estimate per-isolate memory, per-user cost, hosted CPU or production capacity.

Application-wide routing is the control. Fixed partitions bound the number of child graphs in this experiment. A real tenant could own multiple partitions, and many tenants could share a partition. Neither placement policy replaces application authorization. Before choosing one, compare tenant and bounded partition routing under the same load, measure actual isolate memory, exercise teardown and platform eviction, and test reconstruction from a separate durable authority using [the shared state experiments](../shared-state/README.md). Live qualification remains separate. Keep [#81](https://github.com/Gabsch/EdgeBridge/issues/81) open.
