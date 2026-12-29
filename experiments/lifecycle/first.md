# The cost of the first managed request

**29 December 2026 · [#26](https://github.com/Gabsch/EdgeBridge/issues/26).** Keep the application’s routing and JSON registrations. The envelope is a measured cost. Whether it warrants a change depends on which requests and data still cross the boundary. A bodyless GET spent more of its first dispatch decoding that envelope than executing the endpoint. The same decode on the second request took about 0.44 ms.

## What happens after the host is ready?

The [lifecycle application](Probe.cs) uses a fixed GET, a ten-character key in a header and a 30-byte response. In the `ok-eager` path ASP.NET Core routes the request, resolves the scoped origin and executes `Results.Ok` with the template's generated JSON contract. The scope-counting wrapper is present. The [stock SDK comparison](https://github.com/Gabsch/EdgeBridge/pull/68) uses a different application and separate trials.

Medians in milliseconds across eight fresh processes per column, from the [raw trials](first.json). The two runtime configurations are separate checks. Compare stages within each mode.

| Interval ending at marker | workerd | With Node compatibility |
| --- | ---: | ---: |
| Host ready through entry into managed dispatch | 1.966 | 1.774 |
| Adjacent marker without application work | 0.010 | 0.010 |
| First use of WorkerWireJson.Default.FetchRequest and deserialization | 40.064 | 36.318 |
| Transfer lease, request validation, buffers and feature setup | 4.830 | 4.441 |
| IHttpApplication.CreateContext | 1.940 | 1.850 |
| Pipeline entry through first handler instruction, including routing and middleware | 29.247 | 29.328 |
| Handler, result execution and return from ProcessRequestAsync | 10.938 | 11.496 |
| Response completion and snapshot | 0.530 | 0.531 |
| FinishAsync including registered completion and scope cleanup | 0.519 | 0.515 |
| Context disposal | 2.605 | 2.891 |
| Managed unwind and wire reply serialization | 4.417 | 4.615 |
| Scheduler, JS response and loopback read through final byte | 6.719 | 6.696 |
| **First dispatch, measured per trial** | **105.64** | **100.66** |
| Entire first request including initialization | 336.16 | 359.91 |
| Entire second request | 9.49 | 9.98 |
| Decode interval on the second request | 0.442 | 0.440 |

Decode was the largest post-ready interval in 15 of 16 processes. Together, decode and the interval from context creation to handler entry accounted for a median 65.5% and 65.1% of **dispatch**, taking the share within each trial. The latter includes first-use middleware and matcher work. The decode interval includes type initialization and the first call into the source-generated contract. Neither interval identifies an individual method's CPU time. Separate medians need not sum to the total.

## Would smaller framework registrations help?

Two alternatives used Microsoft APIs and returned exactly the same bytes for this greeting. Each comparison uses eight paired first requests with marker emission disabled. The table shows median candidate minus `ok-eager` in the same block, including initialization through response read. A negative value means less time. The counts show how often the candidate was lower.

| Candidate | Plain wall ms | Plain process CPU ms | Node wall ms | Node process CPU ms |
| --- | ---: | ---: | ---: | ---: |
| Explicit JsonTypeInfo with Results.Json | -13.95 (5/8) | -45.49 (6/8) | -11.62 (4/8) | +22.01 (4/8) |
| AddRoutingCore instead of AddRouting | +16.53 (4/8) | +33.87 (3/8) | +0.26 (4/8) | -12.84 (5/8) |

- **JSON.** Passing `HelloJson.Default.Greeting` to the result explicitly changes where serializer configuration comes from. It cannot generally substitute for application-configured options. The total CPU direction reversed across modes. Keep the existing handler.
- **Routing.** A separate matching and nonmatching request tested `/sku/{code:regex(^X+$)}`. Full routing gave 200 for XX and an empty 404 for ZZ. [AddRoutingCore](https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dependencyinjection.routingservicecollectionextensions.addroutingcore?view=aspnetcore-10.0) gave empty 500s for both inputs in both modes. An untimed diagnostic on a copy of the JS entry required the framework's `RegexErrorStubRouteConstraint` in each failure before accepting the observation. The harness restores the entry bytes. The SDK keeps full routing where the application selects it.
- **Conditional comparison.** First complete the [Cloudflare passes](https://github.com/Gabsch/EdgeBridge/issues/47), then evaluate [Microsoft interop](https://github.com/Gabsch/EdgeBridge/issues/49) and [upstream behavior](https://github.com/Gabsch/EdgeBridge/issues/48) for the remaining requests. Only if a material gap persists should [#73](https://github.com/Gabsch/EdgeBridge/issues/73) compare a smaller envelope with the existing source-generated reader. Keep the same endpoint, options, scheduler, body ownership and complete request timing. Require identical request semantics for repeated headers, absent and empty bodies, rejection before scope creation, cancellation, overlap, completion faults and cleanup. Moving the first decode earlier would change the interval without reducing total work.

## Reproduce

From the repository root, offline replay and negative controls require only Python 3.11 or newer.

```bash
python3 -B experiments/lifecycle/first.py experiments/lifecycle/first.json
python3 -B experiments/lifecycle/first_test.py
```

For a fresh run use the [repository toolchain](../../README.md#run-all-development-checks) on Linux x64. No cloud account is used. Keep the output directory private. The diagnostic bundle is for loopback only.

```bash
set -euo pipefail
export WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
export IN_PROCESS_WASM=1
work=$(mktemp -d)
bash experiments/lifecycle/first.sh "$work/bundle"
python3 -B experiments/lifecycle/first.py "$work/bundle" "$work/trials.json" --blocks 8
bash experiments/lifecycle/run.sh
```

The [builder](first.sh) and [instrumentation](mark.py) use disposable copies of [3dba5a3](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465), .NET SDK 10.0.405, Mono and ASP.NET Core 10.0.16, local SDK 0.4.0-alpha.2 and Node 24.24.0 for the recorded run. The [driver](first.py) checks all 13 module digests. Both modes use compatibility date 2026-01-01, new_module_registry, enable_request_signal and Base64 v1. The second adds nodejs_compat. The report includes the manifest digest, workerd, V8 and Python versions.

- Eight blocks cover 17 paths per mode. Eleven reuse the [original comparisons](README.md), one adds eager origin resolution to raw routing, two test the alternatives and three repeat the primary comparisons without marker emission. Each pair of blocks shuffles the stages once and reverses the order on the second pass. All 272 processes share one published input bundle. Each receives two different keys on a preconnected HTTP connection. All 544 responses met exact status, content type and body checks. A separate stats call requires the expected context, scope, origin and callback counts with zero outstanding owners and reservations. The original run separately covers overlap, fault injection, async disposal and recovery.
- Each fixed JS marker writes to a local Unix datagram socket. [Linux SO_TIMESTAMPNS](https://docs.kernel.org/networking/timestamping.html) records arrival time independently of the Worker clock. Marker calls are synchronous and add no awaited network turns. The driver validates marker order and reconciles each vector in nanoseconds to the full wall interval. The first three markers end admission, runtime/entry/exports and host startup respectively. The second request omits them. Process launch to listen is separate. CPU is the entire workerd process clock including concurrent compilation, sampled only around each request.
- All paths still include the counters and stage machinery. For the main greeting the median paired cost of enabling markers was +12.19 ms and +7.30 ms wall across the two modes. Adjacent marker spacing cannot correct for all measurement effects. Avoid claims about steady state, generic framework costs, provider billing or production capacity from these data.
