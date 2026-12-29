# Can the precompiled Worker loader run a Mono AOT application?

**Yes, locally.** On 29 December 2026 both an application-specific relink and the SDK's ahead-of-time build served the existing Orders application under workerd. The Worker still ran the Microsoft loader with the ordinary lexical import, Mono wake adapter, request scheduler and ASP.NET Core pipeline. The stock SDK deliberately rejects these two builds. Keep the product defaults and deployment policy unchanged.

## Measurements

Source [3dba5a3](https://github.com/Gabsch/EdgeBridge/commit/3dba5a39c0f2b45da13401a65f8a6a704b7b9465), Debian 13 Linux x64, .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Emscripten 3.1.56, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. Release, net10.0, browser-wasm, single thread, trimmed, invariant globalization, WebCIL, Jiterpreter off, Base64 request transport. The local compatibility date was 2026-01-01. The [compatibility harness](../../tests/compatibility/setup.mjs) selects the new module registry and request signal, then repeats the HTTP cases with Node compatibility.

| Orders mode | Native Wasm bytes | All 13 modules, bytes | Sum of individually gzipped bytes | One publish, s |
| --- | ---: | ---: | ---: | ---: |
| Stock interpreter | 3,002,854 | 8,616,957 | 3,308,539 | 30.037 |
| Relinked interpreter | 1,491,102 | 7,172,901 | 2,700,885 | 34.329 |
| SDK Mono AOT | 13,841,172 | 19,546,182 | 6,365,821 | 199.646 |

Publish wall times exclude restore and packaging. Concurrent builds shared six CPUs. Use these single samples for reproduction planning only. Relinking removed approximately 17% of raw bytes. AOT grew the raw bundle to 2.27 times stock. All three raw module sums fit under the [documented Workers size limit](https://developers.cloudflare.com/workers/platform/limits/#worker-size) of 64 MiB uncompressed. Only an actual upload can establish acceptance, and the [one-second global startup check](https://developers.cloudflare.com/workers/platform/limits/#worker-startup-time) is separate from first-request CPU. This experiment measured neither hosted CPU nor peak isolate memory. No upload occurred.

Each mode used the same pre-trim SharedApi.dll as Kestrel (SHA-256 `a8d3bcee6677012f08257649495f2a0f3178b38e30505d8da04116f271c33553`). The 25 Orders corpus cases matched in both Worker configurations, including the empty POST, scoped disposal, error recovery and asynchronous inventory. Cancellation before headers and during an origin body read passed in all three hosts of the local test matrix. The [overlap probe](../../tests/request-isolation/run.mjs) passed both production bursts (33 scopes created and disposed each) and owner runs (12 each) for every build. The legacy public driver timed out in **both** relink runs during this matrix, creating two scopes and disposing one in each. The same relink bytes completed those controls in an earlier run. The harness explicitly recognizes this legacy failure. It provides no evidence that relinking caused it.

The [optional greeting fixture](greeting.sh) builds the template's `CornerStore.Worker` separately. Relink produced 7,079,242 raw bytes and SDK AOT produced 19,125,769. These are different applications from Orders. Compare latency only within the same application, request path, service topology and scheduler.

## What Microsoft supplied

The installed [WasmApp.Common.targets](https://github.com/dotnet/runtime/blob/e90aefe1c96f1632dd6892fb72fc179ef60d64a6/src/mono/wasm/build/WasmApp.Common.targets#L598-L688) matched the upstream source byte for byte. `WasmBuildNative=true` alone relinks the runtime. Adding `RunAOTCompilation=true` invokes Mono's LLVM toolchain for the application. This fixture produced 71 AOT registrations including the launcher, shared app, ASP.NET Core routing, JSON and the deduplication module. The experiment also requires application-specific AOT method exports on the final Wasm module. The SDK's default `LLVMOnlyInterp` mode allows interpreter fallback and strips eligible method IL. These checks do not prove every method executed ahead of time. .NET Native AOT is a separate compiler and remains untested.

The pinned SDK accepts `WasmAotProfilePath` and uses Emscripten and Binaryen optimization in the normal publish path. Profile selection, alternative size flags and IL retention need separate pinned builds. Jiterpreter tracing and entry stubs generate new WebAssembly at run time, conflicting with the [precompiled module model](https://developers.cloudflare.com/workers/runtime-apis/webassembly/). Keep those paths off. Test Cloudflare delegation and the upstream contracts before considering a different bridge format.

## Admission rules and negative controls

1. The stock consumer rejects a native build with EB005. The greeting script checks this, then removes only the two compilation-mode predicates in a private, disposable package cache. Native dependencies and threading remain prohibited.
2. The stock validator rejects each nonstock binary at its Wasm hash check. [The lab packer](pack.mjs) selects fixed, reviewed SHA-256 values by application and mode. It binds the entire original loader including its boot manifest, the Wasm binary and native JS glue. The existing Microsoft JS runtime, loader shell, asset-integrity and wake checks stay in place. Two independent clean Orders AOT builds produced the same hashes.
3. The AOT boot manifest moves all 70 WebCIL assets into `coreAssembly` and leaves `assembly` empty. The disposable validator requires this exact layout and checks the entry point there. No boot bytes are rewritten. The Worker receives the original precompiled module through the [existing adapter](../../src/EdgeBridge.Runtime.Mono/precompiled.mjs).
4. Tampered boot, native Wasm, native JS glue, JS runtime and managed assets must each fail for the expected reason. The [workerd identity probe](identity.mjs) checks the Release Mono build, product, source revision and thread mode independently of the app assembly.
5. The pins are for these exact fixtures. For arbitrary apps a trusted builder must bind source, compiler and workload versions, profile, flags, generated native pair, loader and all assets into reviewed provenance. Never accept an expected hash supplied alongside an untrusted artifact. A changed pin requires a fresh investigation.

## Reproduce

Use the repository's [Linux toolchain](../../README.md#run-all-development-checks) and a second writable copy of SDK 10.0.405. The regular SDK on PATH must have no wasm-tools workload. With that workload installed the pinned target rejects the stock combination of invariant globalization and explicit `WasmBuildNative=false`. The [extra task declarations](NativeTasks.targets) run the same Microsoft tasks in process in restricted environments.

```bash
export NATIVE_SDK=/absolute/path/to/second/dotnet-root
DOTNET_ROOT="$NATIVE_SDK" "$NATIVE_SDK/dotnet" workload install wasm-tools --skip-manifest-update
bash experiments/mono-aot/run.sh stock
bash experiments/mono-aot/run.sh relink
bash experiments/mono-aot/run.sh aot
bash experiments/mono-aot/greeting.sh /absolute/path/to/new-private-output
```

The Orders script builds from committed source in a fresh directory. The greeting script retains two local module sets for loopback benchmarks. Keep them private and disposable. The stock EdgeBridge publish workflow and its distribution notices are separate.
