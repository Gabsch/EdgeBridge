# Run Microsoft's ASP.NET Core routing tests on EdgeBridge

This opt-in experiment for [#48](https://github.com/Gabsch/EdgeBridge/issues/48) runs an entire upstream xUnit class across multiple HTTP servers. It checks whether the same tests and application code that Microsoft uses can exercise the packaged Worker.

## Reproduce

Use the [repository toolchain](../../README.md#run-all-development-checks) on Linux x64 with Bash, curl, sha256sum and Python 3.10 or later. Run from the repository root.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
bash experiments/upstream/run.sh
```

This command downloads and executes pinned third-party test code. It requires access to raw.githubusercontent.com and NuGet.org. It runs only on loopback and needs no account or deployment credentials. The normal verification job does not fetch this external suite.

[run.sh](run.sh) downloads eight files from [dotnet/aspnetcore v10.0.16](https://github.com/dotnet/aspnetcore/tree/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test). It checks every file against [sources.sha256](sources.sha256) before compilation, retains the [MIT license](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/LICENSE.txt) alongside the disposable project and removes the workspace on exit. The two native test projects restore with a [NuGet lock file](packages.lock.json). The SDK consumer uses the local feed from [consumer.sh](../consumer.sh). Review source, hashes, case counts and package versions together on upgrades.

## What runs unchanged

- The [MapFallbackTest class](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/MapFallbackTest.cs) provides all requests, theory rows and assertions. One case checks explicit middleware, eight check default and prefixed non-file fallbacks, and four require 404 for file paths.
- [MapFallbackStartup and HelloExtension](https://github.com/dotnet/aspnetcore/tree/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/testassets/RoutingWebSite) compile without edits in a fresh shared project. We supply the ASP.NET Core global imports and call the same startup methods from both launchers. The pre-trim application assemblies must be byte-identical.
- The native baseline uses Microsoft's original [RoutingTestFixture](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/RoutingTestFixture.cs) with TestServer. The other test build substitutes [LoopbackFixture.cs](LoopbackFixture.cs) to connect to the selected listener, preserve the localhost Host header and disable redirects and proxies. The xUnit runner stays on native .NET. The application executes in Kestrel or the actual Mono Worker.
- [verify.py](verify.py) checks process exits and TRX results. Each target must report the same 13 test names without skips. The negative control serves status 418 for every request. It must observe 13 requests and 13 specific assertion failures showing 418. A transport initialization error or an accidental in-memory test pass fails the control.

## Local result

The [saved run](local.jsonl) used .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, Python 3.12.16 and workerd 2026-12-17 with V8 16.0.141.12. The manifest uses compatibility date 2026-01-01 with `new_module_registry` and `enable_request_signal`. The second Worker adds `nodejs_compat`.

| Target | Observed |
| --- | --- |
| Original TestServer | 13 passed |
| Intentional HTTP 418 control | 13 failed as expected |
| Kestrel | 13 passed |
| workerd | 13 passed |
| workerd with Node compatibility | 13 passed |

There are 13 distinct cases. Repeating them across four hosts does not expand coverage. Enabling nullable checks in the consumer produces CS8618 for the upstream `HelloOptions.Greeter` property. The unchanged middleware sets the value when registering the endpoint. These tests cover local HTTP routing. They do not establish hosted behavior, authentication, cancellation, general middleware support or full ASP.NET Core compatibility.

## Picking further upstream tests

| Microsoft tool or test | What it establishes |
| --- | --- |
| [API compatibility tools](https://learn.microsoft.com/en-us/dotnet/fundamentals/apicompat/overview) | Compare public API surfaces and package assets for SDK releases. They cannot observe a Worker request. |
| [Platform compatibility analyzer](https://learn.microsoft.com/en-us/dotnet/standard/analyzers/platform-compat-analyzer) | Find platform annotations during compilation. A useful input to [#34](https://github.com/Gabsch/EdgeBridge/issues/34) alongside trimming diagnostics and real HTTP probes. |
| [ASP.NET Core integration testing](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests?view=aspnetcore-10.0) | TestServer provides an in-memory baseline. Look for tests with a separate application and injected client fixture to exercise a second server. |
| [HostMatchingTests](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/HostMatchingTests.cs) | Next candidate. Needs a larger routing app, explicit test authorities and port preservation while keeping transport on loopback. |
| [MinimalFormTests](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/MinimalFormTests.cs) | Constructs the host inside individual tests and uses antiforgery. Porting selected cases would require a separate adaptation, with explicit provenance and prerequisites. |
| [Mono Wasm.Build.Tests](https://github.com/dotnet/runtime/tree/e90aefe1c96f1632dd6892fb72fc179ef60d64a6/src/mono/wasm/Wasm.Build.Tests) | The matching .NET 10.0.16 [HTTP test](https://github.com/dotnet/runtime/blob/e90aefe1c96f1632dd6892fb72fc179ef60d64a6/src/mono/wasm/Wasm.Build.Tests/HttpTests.cs) builds a Wasm browser app and checks browser HTTP behavior. It needs a different launcher and cannot verify Worker invocation ownership. |

Only the routing class above was executed. Keep upstream assertions, locally adapted cases and Worker-specific regressions separate in any future compatibility report.
