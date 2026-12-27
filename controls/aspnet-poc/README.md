# ASP.NET Core on Mono in local workerd

This isolated experiment runs ASP.NET Core managed assemblies in Microsoft's
.NET 10 browser-wasm Mono runtime, hosted inside the local Cloudflare Workers
runtime. A second Worker submits requests through a service binding. Nothing
opens a socket or publishes to a cloud account.

## Reproduce

Use the full Linux x64 .NET SDK 10.0.405 (includes Microsoft.AspNetCore.App
10.0.16), Node.js 24 and npm. The SDK and managed runtime versions are pinned
because the loader, runtime hash and framework assembly paths are version
specific. Allow package restore from NuGet on a cold machine.

```bash
npm install --no-save --package-lock=false @cloudflare/workerd-linux-64@1.20261217.1
export WORKERD="$PWD/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
IN_PROCESS_WASM=1 bash run.sh
```

If workerd is on PATH, the npm install and WORKERD setting can be omitted.
IN_PROCESS_WASM=1 uses in-process SDK tasks to avoid local IPC requirements
of this build environment. Use a clean checkout when changing dependencies.

## What runs

1. AspNetProbe.csproj targets the WebAssembly SDK and explicitly references
   the locally installed ASP.NET Core implementation assemblies as candidates
   for full IL trimming. This is an experimental assembly selection technique.
   Microsoft does not ship a browser-wasm Microsoft.AspNetCore.App pack with
   this SDK. The server uses WebApplication.CreateEmptyBuilder, AddRouting and
   an IServer singleton. Kestrel never handles an input.
2. Workers 0.2.0 supplies the Mono and JS interop beneath a single FetchEvent
   method. Bundler runs at build time as a desktop .NET executable with the
   ASP.NET shared framework. This lets Workers' entrypoint scanner resolve
   IServer and HttpResponseFeature. The MSBuild task's default load context
   failed to resolve these dependencies. Invoking its internal bundler via
   reflection is specific to this experimental version.
3. prepare.mjs checks the SHA-256 and exported entry point of Microsoft's Mono
   runtime, provides the adapter's expected boot module and replaces an unused
   email import with a throwing stub for local workerd. Only the native
   runtime is a compiled Wasm module. Managed WebCIL assemblies are data.
4. The Worker dispatches a Fetch request to the app through a feature
   collection and IHttpApplication<T>. ASP.NET Core performs route matching
   and middleware execution. An injected service instance correlates the
   response header written by middleware with the endpoint's response.
   The scope counter is diagnostic, local to this one isolate.

## Tests and limits

The nine synthetic requests exercise the pipeline as follows.

- Two sequential GET requests and four GET requests submitted together
  transform the route value after an asynchronous yield. The test compares
  the scope ID from the middleware and endpoint and checks for six distinct
  IDs. This is a functional concurrency check in a local isolate.
- An unmatched GET path exercises the framework's 404 response.
- A JSON POST with a valid value invokes ASP.NET Core ReadFromJsonAsync and
  WriteAsJsonAsync with source-generated metadata. The test verifies the
  JSON, response media type and scope ID. A second JSON POST with a rejected
  value returns 400.
- For every completed request the adapter explicitly runs registered
  OnCompleted callbacks in reverse order, disposes the hosting context and
  checks that the tracked scoped service was disposed exactly once.

The adapter intentionally handles only these paths and their UTF-8 test
bodies. It synthesizes protocol details, buffers the entire payload and
projects a few selected headers. It does not implement full request-target
semantics, OnStarting/HasStarted behavior, streaming, cancellation, general
error handling, host shutdown, body limits or complete header translation.
Do not expose it to untrusted traffic. The generated wrangler.toml does
not express the verified module layout. Local test.capnp does.

The build log reports the raw bytes and sum of per-module gzip sizes of the
tested module set. These are sizing estimates. Cloudflare upload accounting,
startup and per-request CPU, peak memory and ChatGPT Sites packaging still
need independent verification. The local test duration includes test harness
costs and cannot be interpreted as a cloud request latency or CPU benchmark.

## Dependency note

Iñigo Ruiz-Salinas's Workers package version 0.2.0 is MIT-licensed. Its
package metadata names commit 24c652f61fe29bfbf2475b62b536c473523c713f
of iruizsalinas/workers. This source kit consumes it via NuGet. The adapter,
including its host continuation pump, remains a version-specific dependency.
Keep appropriate notices when redistributing generated bundles.
