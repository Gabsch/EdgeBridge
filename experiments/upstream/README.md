# Run Microsoft's routing and authorization tests on EdgeBridge

This opt-in experiment for [#48](https://github.com/Gabsch/EdgeBridge/issues/48) runs three complete ASP.NET Core xUnit classes on the original test hosts, Kestrel and the packaged Mono Worker. The tests use synthetic requests on loopback. The authorization sample always authenticates a fixed principal. Never deploy the sample.

## Reproduce

Use the [repository toolchain](../../README.md#run-all-development-checks) on Linux x64 with Bash, curl, sha256sum and Python 3.10 or later. Run from the repository root.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
bash experiments/upstream/run.sh
```

This command downloads and executes pinned third-party test code. It requires access to raw.githubusercontent.com and NuGet.org. It runs only on loopback and needs no account or deployment credentials. The normal verification job does not fetch this external suite.

[run.sh](run.sh) downloads 25 files from [dotnet/aspnetcore v10.0.16](https://github.com/dotnet/aspnetcore/tree/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b). It checks every file against [sources.sha256](sources.sha256) before compilation, retains the [MIT license](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/LICENSE.txt) alongside the disposable project and removes the workspace on exit. Native xUnit projects restore in locked mode with [TestHost](packages.lock.json) or [MVC Testing](mvc.lock.json). Each SDK consumer uses the local feed from [consumer.sh](../consumer.sh). Review source, hashes, case counts and package versions together on upgrades.

## Routing

- The [MapFallbackTest class](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/MapFallbackTest.cs) provides all requests, theory rows and assertions. One case checks explicit middleware, eight check default and prefixed non-file fallbacks, and four require 404 for file paths.
- [MapFallbackStartup and HelloExtension](https://github.com/dotnet/aspnetcore/tree/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/testassets/RoutingWebSite) compile without edits in a fresh shared project. We supply the ASP.NET Core global imports and call the same startup methods from both launchers. The pre-trim application assemblies must be byte-identical.
- The native baseline uses Microsoft's original [RoutingTestFixture](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/RoutingTestFixture.cs) with TestServer. The other test build substitutes [LoopbackFixture.cs](LoopbackFixture.cs) to connect to the selected listener, preserve the requested Host including any explicit port and disable redirects and proxies. The xUnit runner stays on native .NET. The application executes in Kestrel or the actual Mono Worker.

### Host matching

The ten rows of [HostMatchingTests](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/HostMatchingTests.cs) use the original [UseEndpointRoutingStartup](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/testassets/RoutingWebSite/UseEndpointRoutingStartup.cs), including the routing constraint and hello middleware. All ten request `/api/DomainWildcard`. Each expects HTTP 200 and a string identifying the chosen endpoint. The external fixture accepts only the pinned base addresses and sends their authorities as Host values on requests to the loopback test listener. None of the test domain names is resolved.

Before the [HTTP adapter change](../../src/EdgeBridge.Cloudflare/http.mjs), TestServer and Kestrel passed all ten. Both Worker modes passed six. The four requests for `9000.0.0.1` with no port or port 8888, 5000 or 5001 returned HTTP 500. The loopback listener exposed the literal authority in both `request.url` and Host, but constructing a JavaScript URL threw a TypeError before routing. Substituting only the revised HTTP module restored all four cases. Ports 5000 and 5001 select the port-specific wildcard. The other two cases select the general wildcard.

A separate local check set `builder.Configuration["AllowedHosts"] = "localhost;127.0.0.1"` before calling the same Worker startup. Each Worker mode returned 200 for `localhost`, 400 for all four numeric-looking authorities and `contoso.com`, then 200 for `127.0.0.1`. These local application policy checks are separate from the unchanged xUnit cases. The experiment establishes how the adapter handles an authority delivered by workerd. A different ingress may reject it earlier.

## MVC authorization

- [CustomAuthorizationFailureResponseTests](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Security/test/AuthSamples.FunctionalTests/CustomAuthorizationFailureResponseTests.cs) sends two requests to the same MVC controller. Both policies fail. One returns 404 with a custom body. The other delegates the status to the framework's forbid handler and writes the body through `Response.BodyWriter` in an `OnStarting` callback. Both status and exact message must match.
- The [original sample](https://github.com/dotnet/aspnetcore/tree/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Security/samples/CustomAuthorizationFailureResponse) runs in Microsoft's `WebApplicationFactory` with its original `Program`, startup, controller, authentication handler, policies and [authorization result handler](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Security/samples/CustomAuthorizationFailureResponse/Authorization/SampleAuthorizationMiddlewareResultHandler.cs). A disposable Web SDK project supplies the target framework and implicit imports.
- The external xUnit driver replaces only the client factory with [LoopbackFactory.cs](LoopbackFactory.cs). The two external launchers replace the sample entry point. [AuthorizationLaunch.cs](AuthorizationLaunch.cs) calls the original startup methods and specifies the shared assembly for MVC controller discovery. The Worker roots that sample assembly for the trimmer. Neither launcher changes the upstream authentication handler, policy decisions, result handler or assertions.
- Before the response fix, the unchanged 403 assertion reported `InternalServerError` on both Worker modes. The 404 sibling passed. The adapter tried to start the response a second time on the callback's writer flush. Buffering that write during the existing start allows the callback to finish with the framework's status intact.

## Controls

[verify.py](verify.py) checks xUnit process exits, TRX outcomes and test name sets against the original fixtures. Each external suite must also hit a deliberately wrong HTTP responder once per case. All 25 cases must fail on status 418. A second host control returns 200 with an empty body. All ten host tests must fail on the missing matcher text. Both host controls require all ten distinct authorities on the correct path, including every port, matching the original theory arguments. A second MVC control serves the expected 403 and 404 with empty bodies. Both cases must fail specifically on the missing message, so a plain routing 404 cannot masquerade as an authorization result. A transport initialization error, skipped test or accidental in-memory test pass fails the control. Kestrel and the Worker must receive identical shared application assemblies before trimming.

## Local result

The [saved run](local.jsonl) on 29 December 2026 used .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, Python 3.12.16 and workerd 2026-12-17 with V8 16.0.141.12. The manifest uses compatibility date 2026-01-01 with `new_module_registry` and `enable_request_signal`. The second Worker adds `nodejs_compat`.

| Target | Fallback routing | MVC authorization | Host matching |
| --- | ---: | ---: | ---: |
| Microsoft TestServer / WebApplicationFactory | 13 passed | 2 passed | 10 passed |
| Intentional HTTP 418 control | 13 failed as expected | 2 failed as expected | 10 failed as expected |
| Correct status without the expected body | N/A | 2 failed as expected | 10 failed as expected |
| Kestrel | 13 passed | 2 passed | 10 passed |
| workerd | 13 passed | 2 passed | 10 passed |
| workerd with Node compatibility | 13 passed | 2 passed | 10 passed |

There are 25 distinct cases and 37 deliberate failures. Repeating cases across hosts does not expand coverage. Enabling nullable checks produces CS8618 for the upstream `HelloOptions.Greeter` property, plus CS8767, CS8602 and CS8604 in the host matching application. The latter also has IL2026 warnings for the constraint map and route value link generation. The MVC publish retains IL2026 and IL2104 warnings in MVC and XML code. This result covers the pinned routing and denial cases. It cannot establish general trimming safety, cookie authentication, successful controller action execution, hosted behavior, cancellation or full ASP.NET Core compatibility.

## Picking further upstream tests

| Microsoft tool or test | What it establishes |
| --- | --- |
| [API compatibility tools](https://learn.microsoft.com/en-us/dotnet/fundamentals/apicompat/overview) | Compare public API surfaces and package assets for SDK releases. They cannot observe a Worker request. |
| [Platform compatibility analyzer](https://learn.microsoft.com/en-us/dotnet/standard/analyzers/platform-compat-analyzer) | Find platform annotations during compilation. A useful input to [#34](https://github.com/Gabsch/EdgeBridge/issues/34) alongside trimming diagnostics and real HTTP probes. |
| [ASP.NET Core integration testing](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests?view=aspnetcore-10.0) | TestServer provides an in-memory baseline. Look for tests with a separate application and injected client fixture to exercise a second server. |
| [MinimalFormTests](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Http/Routing/test/FunctionalTests/MinimalFormTests.cs) | Constructs the host inside individual tests and uses antiforgery. Porting selected cases would require a separate adaptation, with explicit provenance and prerequisites. |
| [Mono Wasm.Build.Tests](https://github.com/dotnet/runtime/tree/e90aefe1c96f1632dd6892fb72fc179ef60d64a6/src/mono/wasm/Wasm.Build.Tests) | The matching .NET 10.0.16 [HTTP test](https://github.com/dotnet/runtime/blob/e90aefe1c96f1632dd6892fb72fc179ef60d64a6/src/mono/wasm/Wasm.Build.Tests/HttpTests.cs) builds a Wasm browser app and checks browser HTTP behavior. It needs a different launcher and cannot verify Worker invocation ownership. |

Only the routing and MVC classes above were executed. Keep upstream assertions, locally adapted cases and Worker-specific regressions separate in any future compatibility report.
