# Local Mono smoke test on workerd

A test Worker calls a second Worker through a service binding. The second runs
a .NET 10 C# handler with Iñigo Ruiz-Salinas's **Workers 0.2.0** NuGet package.
The generated host loads Microsoft's Mono WebAssembly runtime, reads a request
body through an asynchronous API, yields in C#, and returns a transformation
computed by managed code. No HTTP listener, Cloudflare account or deployment is
needed. The test only uses synthetic inputs.

## Run

Tested on Linux x64 with .NET SDK 10.0.405, Mono browser-wasm 10.0.16,
Node.js v24.24.0 and workerd 2026-12-17 (V8 16.0.141.12). Install that SDK
and put `dotnet` and `node` on PATH. The SDK pin is deliberate because the
adapter depends on generated loader details. NuGet access is needed on a cold
cache. No optional .NET workloads are required in the verified configuration.

If `workerd` is already on PATH, run `bash run.sh`. Alternatively, the exact
Linux x64 binary can be installed from npm inside this directory.

```bash
npm install --no-save --package-lock=false @cloudflare/workerd-linux-64@1.20261217.1
export WORKERD="$PWD/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
IN_PROCESS_WASM=1 bash run.sh
```

The verified run used `IN_PROCESS_WASM=1`. This asks MSBuild to execute six
existing WebAssembly and ILLink tasks in process, because the local sandbox
disallows IPC sockets. It also disables the shared compiler. Ordinary developer
machines can usually omit it. The script restores packages before applying
these overrides. It writes generated files to `bin/`, `obj/`, `dist/` and
`test.capnp`. Use a clean checkout when changing SDK or package versions.

## Interpret the result

- A passing `workerd test test.capnp` exercises two sequential POST requests,
  four requests submitted concurrently and one rejected request. The test
  checks HTTP status, .NET version family, runtime identifier, architecture,
  the result of each transformation and a counter for this local instance.
  The counter is diagnostic only. A deployment can route requests to different
  isolates, and process-local state does not persist reliably.
- The C# result includes `.NET 10.0.16|browser-wasm|Wasm|1|24OLLEH` for
  `Hello42`. The loader's Mono identity is checked separately by inspecting
  the native module for the `mono_wasm_load_runtime` export before the test.
  The native SHA-256 must match the binary from Microsoft.NETCore.App.Runtime.Mono.browser-wasm
  10.0.16. JavaScript verifies the transformation independently.
- The input limit is applied after reading the body. Keep this experiment local.
  No general production body limit, streaming, external fetch or auth is tested.
- The byte counts printed by `prepare.mjs` cover only the probe's imported
  modules. The gzip value sums separate Node gzip outputs. Neither number is
  a provider-computed billable size or a measurement of runtime memory.
- This baseline only tests local Mono execution. See the separate combined
  experiment for ASP.NET Core and the product brief for deployment status.

## Why the preparation step exists

Workers' default bundle hook expects an AppBundle layout. The stock SDK emits
`publish/wwwroot`, so the script explicitly runs the package's
`WorkersPublishBundle` target with the managed assembly and directory paths.
The adapter expects a separate boot module. The SDK already embeds the full
configuration in `dotnet.js`, so a tiny companion module supplies only the
additional settings. Registering the whole configuration twice duplicates
native assets.

The full adapter imports an optional email implementation unavailable in this
workerd configuration. Preparation replaces just that import with a class
that always throws. The smaller HTTP-only adapter in package 0.2.0 referenced
an absent `headersEnvelope` helper during testing. The full adapter avoids that
problem. Review these workarounds before upgrading.

The generated Cap'n Proto config registers the native runtime as compiled
Wasm and managed WebCIL assemblies as data. Both have a `.wasm` suffix.
The six JavaScript modules use the ES module type. The test harness itself is
a separate service. Ignore the package-generated Wrangler config for this
experiment because its native-module glob assumes an unfingerprinted filename.

## Upstream and reuse

The referenced Workers NuGet package is MIT-licensed. Its published metadata
identifies commit `24c652f61fe29bfbf2475b62b536c473523c713f` in
`iruizsalinas/workers`. This experiment consumes that dependency through NuGet,
including its JavaScript adapter and continuation handling. No upstream
binaries are included in the source kit. Retain the appropriate upstream
notices if distributing generated bundles. The adapter depends on specific
Mono loader behavior, including a continuation pump and timer adaptation.
A future deployment test must evaluate concurrency and request isolation
separately.
