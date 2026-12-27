# 0003. Preserve the SDK loader and supply one precompiled module

**Status** Experimental, 27 December 2026. Verified locally on Linux x64 with .NET SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 1.20261217.1 and V8 16.0.141.12.

## What changed

The [SDK packer](../../src/EdgeBridge.Sdk/pack.mjs) adds one 49-byte import, including its line feed, before the original `dotnet.js` bytes.

```js
import { WebAssembly } from './precompiled.mjs';
```

The [adapter](../../src/EdgeBridge.Runtime.Mono/precompiled.mjs) is a separate module. The import gives this one loader a local binding. All other modules retain the host's WebAssembly API. The packer checks the whole generated body for byte equality after the prefix. It makes zero replacements inside the SDK JavaScript.

| Input | Original lab | New sample |
| --- | --- | --- |
| Native Wasm | Precompiled module | Same unchanged bytes registered as a Wasm module |
| Runtime and native JavaScript | Renamed and normalized | Original fingerprinted names and exact bytes |
| JavaScript resource imports | Two dynamic imports replaced | SDK resolves its own modules |
| Worker environment | Shadowed process and substituted module URLs | Worker module registry, no global changes |
| Native compilation | Replaced a section of minified loader code | Module-local `compileStreaming` adapter |
| Managed assemblies | Embedded WebCIL | Validated WebCIL embedded by original resource name |

The Worker configuration uses `new_module_registry` with compatibility date 2026-01-01. It supplies the module URLs that the generated scripts use. The isolation and startup tests also enable `enable_request_signal`. Both variants of the loader tests run with and without `nodejs_compat`. An unbundled module graph is part of the test contract. The original seven-module private deployment used the earlier packer.

## Why one import remains

The [stock control](../../tests/stock-loader/worker.mjs) validates the native bytes, compares their digest to the SDK metadata and hands the unmodified loader a real Wasm response. Both workerd variants reject dynamic compilation. The harness requires the specific WebAssembly compile error, loader stack and verified input, even when Node compatibility subsequently terminates the worker.

The [resource loader](../../src/EdgeBridge.Runtime.Mono/load.mjs) instead issues a response for the expected native filename. Only that exact, unused response can retrieve the precompiled module. The scoped adapter rejects clones, duplicate use and foreign responses. It never compiles bytes. The SDK still installs Mono's imports and instantiates the module. Managed WebCIL uses ordinary responses. The body of Microsoft's loader remains intact.

This is a compatibility adapter that depends on the pinned loader's behavior. A generic Emscripten instantiation override in a local experiment bypassed Mono's import setup. Completing an internal loader promise would also depend on private APIs. Revisit this decision when .NET accepts a precompiled module directly. Keep the failing stock comparison until a positive replacement covers the same startup and request tests.

## Build contract

From the repository root, after installing the prerequisites in the [README](../../README.md), use a fresh destination to retain a sample bundle for inspection.

```bash
dotnet publish samples/Worker/Worker.csproj -c Release -m:1 -p:UseSharedCompilation=false
node src/EdgeBridge.Sdk/pack.mjs samples/Worker/bin/Release/net10.0/publish/wwwroot/_framework "$(dotnet --version)" sample samples/Worker/dist
node runtime/verify-modules.mjs samples/Worker/dist/server samples/Worker/dist/manifest.json
```

The CLI supports the three repository fixtures and a [consumer mode](../../sdk/README.md) for projects built from local packages. Consumer mode checks the requested assembly name against the boot manifest and loads the package-supplied entry point. The `sample` mode selects the Worker launcher. The `mono` and `integrated` modes use the same test entry and check the presence or absence of the ASP.NET Core export. The sample bundle includes the runtime helpers and its full module manifest. Register `mono.wasm` as a WebAssembly module. The sample has synthetic inventory. A packaged application using host I/O needs the `ORIGIN` service.

The [validator](../../src/EdgeBridge.Sdk/validate.mjs) checks the SDK, loader digest outside the boot JSON, delimiter counts, supported configuration, native and JavaScript pins, resource names, WebCIL digests, exact entry virtual path and build mode. Unsupported asset overrides fail before packaging. The build reuses the bytes it checked, creates a temporary sibling only after validation, and publishes by renaming it to a new directory. Fixture modes refuse an existing destination. The SDK can republish over a matching unmodified consumer bundle after verifying its files. The SDK-generated boot data remains a trusted build input. This check is for compatibility and accidental changes.

When upgrading, review the SDK source, configuration shape, loader and payload hashes together. Rerun the immutable lab, stock rejection, both SDK targets, the shared application and disconnect tests. Updating a hash alone is insufficient.

## Shared startup and recovery

One pending startup per isolate covers preflight, Mono creation, export lookup and the managed host. C# starts the host before request dispatch and caches its initialization task. A later request cannot restart a partially initialized host. Individual disconnects release their own slots. The shared boot has a separate 10-second default deadline.

| Failure | Result for waiting requests | Next request |
| --- | --- | --- |
| First side-effect-free preflight failure | HTTP 503 | One new attempt |
| Repeated preflight failure | HTTP 503 | HTTP 503 until a fresh isolate |
| Mono, exports, managed host or driver failure | HTTP 503 | HTTP 503 until a fresh isolate |
| Shared boot deadline | Pending callers can hit their own 504 deadline or receive 503 | Retire the startup instance, suppress late completion |

The Worker emits one `EDGEBRIDGE_STARTUP` record per failed attempt with the build version, stage, attempt, retry decision and timeout flag. HTTP error bodies omit internal exceptions. The host controls isolate recycling. The deadline bounds how long the dispatcher waits and cannot interrupt synchronous execution inside Mono.

The [cold-start suite](../../tests/worker-startup/run.mjs) holds eight callers at a barrier. It verifies one managed startup on success, shared failure followed by one successful retry, permanent preflight failure, and a thrown acknowledgment immediately after `WebApplication.StartAsync`. That last case checks managed host disposal and rejects all later calls in the same isolate. The [deadline tests](../../tests/startup/lifecycle.test.mjs) simulate late completion using a controlled clock.
