# Static Razor components in a Worker

Local experiment on EdgeBridge `3dba5a39c0f2b45da13401a65f8a6a704b7b9465`. This is the static rendering control for Interactive Server research. The Worker runs Microsoft's Razor endpoint and form handler inside Mono. No SignalR transport or Blazor circuit is registered.

## Reproduce

Use the [repository prerequisites](../../README.md#run-all-development-checks) on Linux x64 and curl. These commands explicitly download and execute pinned Microsoft test components and browser assets from GitHub and NuGet. The temporary project uses an offline package feed. Generated keys, project files and test processes are discarded. Keep this synthetic fixture local.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
bash experiments/razor/run.sh
```

For the additional browser checks, install Python Playwright and its Chromium in an isolated environment, or set `RAZOR_CHROMIUM` to an existing Chromium executable.

```bash
python3 -m pip install playwright==1.62.0
python3 -m playwright install chromium
bash experiments/razor/run.sh --browser
```

## Boundary

The [shared project](Site.cs) uses the Razor SDK, `AddRazorComponents`, `UseAntiforgery` and `MapRazorComponents<Root>`. The [router](Root.razor), [layout](Shell.razor), [page](Greet.razor) and named form compile into the shared assembly. The harness compares both copies before trimming. The Worker keeps the application assembly as a linker root for discovery. No framework fork, SDK default or new loader adaptation is involved.

- The [cookie experiment](../cookies/README.md) provides the disposable Data Protection key manager and host-backed encryptor. ASP.NET Core generates and validates the antiforgery tokens. Each process gets different test material. The Worker needs Node compatibility. Key provisioning and rotation remain open in [#43](https://github.com/Gabsch/EdgeBridge/issues/43).
- With the asset route removed, both hosts still render the HTML and return 404 for the script. The harness requires that negative control on every run. A script tag alone does not publish an asset. With all Razor files in the library, the Kestrel launcher needs `RequiresAspNetWebAssets=true`, `UseStaticWebAssets` and `MapStaticAssets`. The [Worker asset route](asset.mjs) returns the same pinned bytes before invoking the managed handler. This local workerd data module tests byte delivery. Cloudflare Static Assets routing, cache behavior, costs and avoided Worker invocations require [#71](https://github.com/Gabsch/EdgeBridge/issues/71).
- The browser receives [Microsoft's blazor.web.js](https://www.nuget.org/packages/Microsoft.AspNetCore.App.Internal.Assets/10.0.16) directly, 200,648 bytes. The browser check limits requests to the three pages and that script, rejects WebSockets and page errors, and verifies a server-rendered POST. The harness stops Kestrel before starting workerd and rejects any Kestrel assembly in the Worker.
- [run.sh](run.sh) verifies SHA-256 for the NuGet package, the script, the [upstream MIT license](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/LICENSE.txt) and two unmodified upstream components. [CounterComponent](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/test/testassets/BasicTestApp/CounterComponent.razor) is an inert control. [FormThatCallsNavigationManagerRefresh](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/test/testassets/Components.TestServer/RazorComponents/Pages/Forms/FormThatCallsNavigationManagerRefresh.razor) exercises enhanced form navigation. [verify.py](verify.py) reproduces the refresh assertions from [NoInteractivityTest](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/test/E2ETest/ServerRenderingTests/NoInteractivityTest.cs) in Playwright. Count these as upstream test assets with local assertions, separately from the [original xUnit classes](../upstream/README.md).

## Local observation on 29 December 2026

Debian 13 x64, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, EdgeBridge source packages 0.4.0-alpha.2, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. Worker date 2026-01-01 with `new_module_registry`, `enable_request_signal` and `nodejs_compat`. Release build, default interpreter and Base64 transport. Browser run with Playwright 1.62.0 and Chromium 149.0.7827.0.

| Probe | Kestrel and local workerd |
| --- | --- |
| Two names, layout and scoped injection | 200. Page and layout share the same service ID. Each request gets a different ID. |
| Named POST with matching antiforgery pair | 200. The managed form handler binds the field and the renderer HTML-encodes `<C#>`. |
| Missing token, missing cookie, different session cookie | 400 for each case. The subsequent valid GET succeeds. |
| Missing route, browser runtime path | 404 for both |
| Framework client | 200, byte-identical to the pinned script |
| Microsoft counter | 200, renders zero. Clicking leaves the value at zero and sends no request. |
| Microsoft refresh form | 200, browser POST returns 302. The new GET renders a different GUID. |

The raw HTTP check compares four greeting responses and the static counter after normalizing only request-scoped GUIDs and antiforgery tokens. Browser-only checks require `--browser`. A local publish produced 13 SDK modules, 97 managed resources and about 5.18 MB summed gzip before adding fixture modules and the browser asset. The manifest sum is a local size indicator. No upload or hosted limit verification was performed.

**Limits.** [Microsoft marks AddRazorComponents as unsafe under trimming](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/src/Components/Endpoints/src/DependencyInjection/RazorComponentsServiceCollectionExtensions.cs). Publish emitted IL2026, IL2110, IL2111 and IL2104. The upstream counter produced CS8604. Repeat on each SDK update. Rendering this small rooted app gives no assurance for arbitrary trimmed apps, streaming rendering, circuit state, deployment capacity or Interactive Server.
