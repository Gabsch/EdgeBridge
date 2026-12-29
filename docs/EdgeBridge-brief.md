# EdgeBridge

## ASP.NET Core on Cloudflare Workers with Mono WebAssembly

This brief records the original experiment. See [the later hosted results](../evidence/qualification/README.md) for the independent Cloudflare reproduction and additional Sites challenges.

This brief records the original feasibility decision. See the [roadmap](../ROADMAP.md) for the current plan and the [shared sample](../samples/README.md) for work on application portability.

**Product exploration and proof of concept · 27 December 2026**

Open-source research prototype · MIT · No NuGet package

> **Decision**
>
> Build a small ASP.NET Core hosting adapter for Fetch-based environments. A private Cloudflare Worker deployed through ChatGPT Sites executed the integrated lab. The owner observed the C# calculation, a round trip through JavaScript and the ASP.NET Core route, including request-scope disposal. The next product question is how much application code can run unchanged under both Kestrel and the Worker.

### What the product should do

A team has a small ASP.NET Core API with a route group, scoped services, middleware and JSON contracts. It wants to run that API close to its users without teaching its application code a new event model. **The unit of portability is an ASP.NET Core endpoint and its pipeline.** The server handles the differences between a socket listener and a platform calling Fetch.

Start with short, stateless HTTP endpoints, such as a validation API, a calculation endpoint or a webhook receiver with a bounded JSON payload. Application code should use ASP.NET Core types. An optional provider adapter can expose platform-specific bindings through dependency injection.

The first useful release would let a maintainer share endpoint registration and business code between two small launchers, one for Kestrel and one for the Worker. A publish profile with zero changes to an existing application is a later usability goal. Existing applications can carry assumptions about files, native dependencies, threads and process lifetime. The SDK should detect those constraints early and identify the affected dependencies.

## What ran

| Experiment | Observation | Boundary |
| --- | --- | --- |
| Minimal WASM control | A 44-byte arithmetic module passed five checks in Node and Sites accepted the private deployment | This isolates basic module packaging |
| Microsoft Mono alone | A fresh build of the custom host passed both local workerd configurations | Five managed resources, no ASP.NET assemblies |
| ASP.NET Core on Mono | Real `WebApplication`, middleware, DI, `MapGet`, source-generated JSON, 404 and request disposal passed locally | A deliberately small GET adapter |
| Overlapping requests | Eight batches of 32 per configuration, 512 correct responses in total. Every request had a distinct scope within its run, disposed once | A functional check, with no throughput or capacity claim |
| Independent implementation | A second adapter using Workers 0.2.0 passed nine local requests including JSON POST, validation failure and an unmatched route | Its POST capability is separate from the published build |
| Publication | Sites reported success for the private Cloudflare-backed deployment. The seven uploaded files matched the manifest and passed a local replay after extraction | The deployment receipt establishes publication |
| Hosted execution | The owner ran `/?q=ChatGPT` on the private Site. The rendered page showed the expected managed and async results, ASP.NET Core HTTP 200 and scope 3 disposed once | One owner-observed challenge. Independent reproduction, a second input and a direct Workers deployment remain open |

The local test harness submits Fetch requests from a second Worker through a service binding. It uses no browser, HTTP listener or upstream application. Both normal mode and `nodejs_compat` were tested in workerd with compatibility date 2026-01-01. The comparison implementations have their own configurations.

### One check that exercises the entire stack

The following data comes from the local replay of the build submitted to Sites. It is an example of a successful combined check.

```json
{
  "framework": ".NET 10.0.16",
  "rid": "browser-wasm",
  "architecture": "Wasm",
  "assemblyId": "90eb88f3-b6c2-43bd-ab8a-540cf448a1ea",
  "input": "Sol62",
  "seq": 19,
  "output": "26LOS",
  "asyncOutput": "726LOS",
  "route": {
    "input": "Sol62",
    "output": "726LOS",
    "scope": 1,
    "status": 200,
    "disposals": 1
  }
}
```

The C# function uppercases and reverses the input. Its asynchronous version calls back into JavaScript, waits on the Worker scheduler and receives the input with a 7 appended. Managed code resumes and transforms the new string. The API route exercises the round trip again, serializes the result in C# and reports the service ID. Middleware independently places the ID in a response header. The combined check verifies the identifiers and observes disposal after completion.

The Worker verifies the expected string independently. Its returned result comes from the managed export. Removing only the application assembly from a copy of the archive caused a boot error and HTTP 500. The native WASM binary matches Microsoft's Mono runtime pack byte for byte. This combination gives stronger evidence than a page displaying a framework name.

### What the hosted test establishes

On 27 December 2026 the owner opened the deployed root page with a different input from the local replay. The page renders inside the Worker. It contains no application-side browser JavaScript.

| Check | Value displayed for `ChatGPT` |
| --- | --- |
| Synchronous C# output | `TPGTAHC` |
| C# after the JavaScript callback | `7TPGTAHC` |
| ASP.NET Core route | HTTP 200 and `7TPGTAHC` |
| Scoped service | ID 3, disposed once |
| Runtime | .NET 10.0.16, Wasm, `browser-wasm` |
| Managed module version ID | `90eb88f3-b6c2-43bd-ab8a-540cf448a1ea` |

The module version ID matches the local replay of the archived deployment. The Worker issues an internal dispatch to `/api/probe/ChatGPT` and verifies the route result, scope header and disposal before rendering the page. The status shown belongs to that route. Scope IDs are local counters and reveal no reliable total request count.

The redacted transcription is in `evidence/hosted-verification.json`. The available Worker log queries returned zero events. The observation establishes the result seen by the owner. It does not provide raw HTTP headers, independent telemetry, hosted concurrency measurements or a direct deployment to a separate Cloudflare account. An independent reproduction should retain a fresh `/verify` response and compare it with its own build.

## Architecture

```text
Build
  C# application + selected ASP.NET Core implementation assemblies
      .NET 10 WebAssembly SDK and IL trimming
      pinned loader adaptation + native module + managed data
      Worker module set

Request
  Cloudflare HTTP and TLS
      fetch(Request) in the Worker
      .NET JS interop → managed Dispatch(method, path)
      FetchServer : IServer → IHttpApplication<TContext>
      middleware → endpoint routing → scoped services → JSON
      completion callbacks → context disposal → Fetch Response
```

**Cloudflare owns the network connection.** ASP.NET Core's server interface supplies an existing boundary for request dispatch. At startup the adapter captures the generic application in a delegate. Each request receives its own feature collection, request and response features, buffer and hosting context. The server calls `CreateContext`, awaits `ProcessRequestAsync`, completes the response and calls `DisposeContext` in a finally block. The test implementation provides an observation feature for its lifecycle assertions. [1]

**The bootstrap is intentionally small.** `WebApplication.CreateEmptyBuilder` avoids a default server registration. The code explicitly adds routing, a singleton `IServer` and a scoped service, then starts the application with `StartAsync`. No Kestrel assembly appears in the trimmed output. The build still takes the installed shared framework as input. A complete host must explicitly decide how to handle configuration, host filtering, forwarding, shutdown and cancellation. [2]

**Mono runs inside the server-side isolate.** The `browser-wasm` target supplies a usable Mono runtime and JS interoperability. The name describes how .NET was built. The Worker loads it without a browser. The main implementation has no dependency on SharpFlare or the Workers package. It uses the SDK's standard native Mono module, our own JavaScript glue, and a modified copy of the generated loader. The SDK installation and the runtime binary stay unchanged.

### How the first implementation works

| Constraint | Approach taken | Product consequence |
| --- | --- | --- |
| Workers require precompiled WASM | Statically import the native module. Adapt the generated loader at build time where it normally compiles bytes. Resolve the two JS runtime imports locally | Pin loader versions, test the exact transformation and pursue an upstream loader hook [3, 4] |
| Native WASM and WebCIL both end in .wasm | Import only Mono as executable WASM. Package managed WebCIL as Base64 data in a separate JS module | Less dependence on provider file-type rules, with extra decoding, memory and size costs |
| ASP.NET Core lacks a browser-wasm runtime pack in the tested SDK | Use the matching SDK shared framework's implementation assemblies as candidates for full trimming | Experimental. Build a controlled selection mechanism and test every supported framework update |
| Requests can overlap on one isolate | Share initialization per isolate, create a fresh HTTP context and scope per request, and keep only diagnostic counters in managed static state | Shared runtime scheduling still crosses request boundaries. Test ownership and cancellation [5] |
| First async attempt stalled under concurrency | While a call is outstanding, yield to the host and invoke Mono's internal background executor, with a bound of 128 iterations | This workaround depends on an internal API. The loop bound does not cancel managed work or provide a wall-clock guarantee |

The scheduler is the most important unresolved engineering issue. The first async call looked healthy. With 16 submissions, workerd later canceled a request whose promise could no longer progress. Keeping the request awake alone also failed. Explicitly dispatching Mono background work restored progress in our test. The next experiment must check real I/O, task ownership, independent cancellation and recovery after a failed initialization. A loop that happens to pass local tests is insufficient for a production host.

## Measurements and constraints

The following table covers the original lab. For the SDK template, see the [three-way measurements and preview decision](../benchmarks/README.md), including the protocol, raw observations and a separate hosted check.

| Release build | Managed resources | Sum of raw modules | Sum of individual gzip sizes |
| --- | ---: | ---: | ---: |
| Direct Mono-only control | 5 | 4,845,988 B | 1,844,645 B |
| Direct ASP.NET Core build submitted to Sites | 65 | 8,109,663 B | 3,113,091 B |

The integrated build added **3,263,675 bytes**, about 3.11 MiB, to this particular payload. Of the 65 managed resources, 20 are named `Microsoft.AspNetCore.*`. The 3,002,854-byte native Mono module is identical in both builds. A separate clean build changed some managed fingerprints and compressed sizes. Binary reproducibility across source directories remains open.

Cloudflare's direct Workers documentation lists 128 MB per isolate, a 64 MiB uncompressed bundle and a one-second global startup budget on the documented standard plans. Sites' provider guidance confirms the 128 MB isolate limit and HTTP-only external connections for this target. It does not establish a particular direct Workers plan or its CPU allowance. Treat provider-specific limits separately. [6]

The lab defers initialization to the first relevant Fetch invocation. That moves the cost to the first request. The test durations include the harness and cannot establish hosted CPU time, cold-start latency, memory headroom or cost. Base64 strings, decoded buffers, the JS heap, the managed heap and parallel requests all matter. Record measurements before choosing a supported workload envelope.

## Prior art and product position

| Work | What it establishes | Decision for EdgeBridge |
| --- | --- | --- |
| Microsoft dotnet-wasi-sdk and experimental Spin .NET SDK | A custom host can dispatch to ASP.NET Core. The Spin sample also documents framework compatibility patches [7, 8] | Build on the established IServer contract. Avoid claims of inventing ASP.NET on WASM |
| James Flower's deployed .NET 8 WASI example | A managed console workload ran on a hosted Cloudflare Worker in 2024 [9] | Useful historical baseline. The current lab uses browser-wasm JS interop |
| Iñigo Ruiz-Salinas, Workers 0.2.0 | A C# Worker model, WASM adapter and bundle generator. The current project has since changed direction [10] | Retain a pinned reproduction as a comparison. Own the application host and test coverage |
| Sébastien Ros, SharpFlare | Ahead-of-time C# compilation with a Cloudflare-specific programming model [11] | Its priorities include compact Workers. EdgeBridge should publish ASP.NET compatibility and operating costs |

**The product opportunity is measurable application portability.** A demo that boots Mono is useful evidence. The first persuasive user story will be an existing small API that can be deployed either way and passes the same tests without edits to its handlers. Validate demand by asking early adopters for representative APIs and measuring the changes required. A broad market or a commercial support business has yet to be demonstrated.

## Initial sequencing proposal

The table below records the original feasibility plan. The [adopted roadmap](../ROADMAP.md) now puts the runtime and HTTP work ahead of the full portability milestone. The small shared sample runs alongside it.

| Milestone | Work and exit criterion |
| --- | --- |
| 0.1 · Reproducible lab | First private hosted observation and local negative control complete. Repeat with a second hosted input, collect an independent reproduction and test direct Cloudflare Workers |
| 0.2 · Shared application | Put endpoint registration, middleware, DTOs and services in one assembly with two launchers. Run the same golden requests against Kestrel and the Worker. Explain every deviation |
| 0.3 · Correctness under load | Handle bounded bodies, headers, callbacks, disconnects, failure paths and asynchronous disposal. Prove real host I/O and memory behavior. Resolve the scheduler dependency or formally limit the supported runtime |
| 0.4 · Developer experience | Package a versioned server adapter, a provider integration and a build target. Fail clearly on unsupported SDKs and dependencies. Test upgrades from clean restores |
| Public preview | Document the supported subset, comparative measurements, release process, notices and contribution policy. Separate owner-specific deployment settings from the public tree |

**Initial exclusions** include full MVC compatibility, EF Core providers, platform-specific database abstractions, streaming, WebSockets, background services, durable state, multiple hosting platforms and universal NuGet compatibility. The current adapter synthesizes some HTTP metadata, passes a small set of fields over a delimiter-based interface and buffers responses. It cannot safely serve arbitrary HTTP traffic.

**Source distribution.** EdgeBridge keeps its main implementation in `runtime/`, optional comparisons in `controls/` and redacted results in `evidence/`. The MIT license covers original contributions. See `THIRD-PARTY-NOTICES.md` before distributing generated output. Source publication does not grant access to the private lab. The first release decision depends on compatibility and resource measurements.

## Source notes

The references below give the exact project, document or pinned revision for each decision. Links are search shortcuts. The source kit contains the primary experimental evidence in `evidence/`.

1. [Microsoft Learn, IHttpApplication<TContext> and IServer, ASP.NET Core 10](https://www.google.com/search?q=site%3Alearn.microsoft.com+IHttpApplication+CreateContext+ProcessRequestAsync+DisposeContext+aspnetcore+10). Request lifecycle.
2. [Microsoft, WebApplicationBuilder.cs](https://www.google.com/search?q=site%3Agithub.com%2Fdotnet%2Faspnetcore+WebApplicationBuilder.cs+empty+Kestrel+ConfigureSlimWebHost). Repository `dotnet/aspnetcore`, tag `v10.0.16`, file `src/DefaultBuilder/src/WebApplicationBuilder.cs`, lines 149–196. Compared with the installed SDK's bundled runtime identifier list.
3. [Cloudflare, WebAssembly runtime APIs](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com+Workers+WebAssembly+pre-compiled+modules+WASI+threading). Module loading and WASI limitations.
4. [Microsoft, Mono WebAssembly loader](https://www.google.com/search?q=site%3Agithub.com%2Fdotnet%2Fruntime+streamingCompileWasm+createEmscriptenMain). Tag `v10.0.16`, directory `src/mono/browser/runtime/loader/`, files `run.ts` lines 519–533 and `assets.ts` lines 747–776. Also [Microsoft JS interop documentation](https://www.google.com/search?q=site%3Alearn.microsoft.com+JSImport+JSExport+WebAssembly+Task+Promise+dotnet).
5. [Cloudflare, How Workers works](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Freference%2Fhow-workers-works+concurrent+requests+single+thread). Request overlap and isolate lifetime.
6. [Cloudflare, Workers limits](https://www.google.com/search?q=site%3Adevelopers.cloudflare.com%2Fworkers%2Fplatform%2Flimits+Worker+size+uncompressed+startup+time), reviewed 27 December 2026. ChatGPT Sites provider capability response and private deployment receipt, same date.
7. [Microsoft, archived dotnet-wasi-sdk](https://www.google.com/search?q=site%3Agithub.com%2Fdotnet%2Fdotnet-wasi-sdk+WasiCustomHostServer), commit `6844eb7c7878b61c75423d960a6b7e4195b97c2d`, `src/Wasi.AspNetCore.Server.CustomHost/WasiCustomHostServer.cs`.
8. [Experimental Spin SDK for .NET](https://www.google.com/search?q=site%3Agithub.com%2Fdicej%2Fspin-dotnet-sdk+WasiHttpServer+AspNetCore), commit `1e353c974c63e851b02d8d5d06947a0b769456fa`, `samples/http-aspnetcore/WasiHttpServer.cs` and README.
9. [James Flower, Running .NET 8 on Cloudflare Workers](https://www.google.com/search?q=site%3Ajflower.co.uk+Running+.NET+8+on+Cloudflare+Workers), 12 July 2024, deployment section.
10. [Workers 0.2.0 on NuGet](https://www.google.com/search?q=site%3Anuget.org%2Fpackages%2FWorkers%2F0.2.0+browser-wasm+Cloudflare), package metadata revision `24c652f61fe29bfbf2475b62b536c473523c713f`. Also [iruizsalinas/workers](https://www.google.com/search?q=site%3Agithub.com%2Firuizsalinas%2Fworkers+Cloudflare+Workers+JavaScript), historical README at `b1e75e43689419955b523ae622806feae42b443e` and current project description.
11. [Sébastien Ros, SharpFlare](https://www.google.com/search?q=site%3Agithub.com%2Fsebastienros%2FSharpFlare+C%23+Worker+NetWasm), README at `62c95f0cf8530a1ada873d2f4b7f608e9404c0f6`. The comparisons concern programming models. No head-to-head performance benchmark was run.
