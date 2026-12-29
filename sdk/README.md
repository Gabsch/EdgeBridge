# Publish a Worker from an ASP.NET Core application

For offline inspection of compiled applications, use the [compatibility report](../tools/compatibility/README.md). For optional deployment checks, see [route capabilities](capabilities.md). A required capability with missing evidence stops packaging. The check never changes application middleware.

This experimental profile builds a directory of Worker modules locally.
It needs no Cloudflare account, token or deployment configuration. The demo
packages are built from this checkout and have no public release.

## Try it

Use Linux x64, .NET SDK 10.0.405 with its ASP.NET Core 10.0.16 shared framework,
and Node 24.24.0. Start at the repository root. The feed below is temporary.
The template installation uses an isolated .NET CLI home. Keep this shell
open for the remaining commands.

```bash
repo="$PWD"
lab="$(mktemp -d)"
export DOTNET_CLI_HOME="$lab/cli"
cp global.json "$lab/"
bash sdk/pack.sh 0.4.0-alpha.1 "$lab/feed"
dotnet new install "$repo/sdk/template"
cd "$lab"
cat > NuGet.Config <<'CONFIG'
<configuration>
  <packageSources>
    <clear />
    <add key="local" value="feed" />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
  <packageSourceMapping>
    <packageSource key="local"><package pattern="EdgeBridge.*" /></packageSource>
    <packageSource key="nuget.org"><package pattern="Microsoft.*" /></packageSource>
  </packageSourceMapping>
</configuration>
CONFIG
dotnet new edgebridge --name CornerStore
cd CornerStore/Worker
dotnet publish -c Release -p:PublishProfile=Cloudflare
```

Look in `bin/Release/net10.0/publish/edgebridge/`. The directory contains
`manifest.json` and `server/`. The latter holds the entry module, loader,
runtime assets, precompiled Mono and managed WebCIL payload. The manifest
lists module hashes, byte sizes, package version, assembly names, compatibility
date and flags. `edgebridge-notices/` beside it contains upstream notices.

Run the same handler on Kestrel from the Worker directory.

```bash
dotnet run --project ../Kestrel -- --urls http://127.0.0.1:5080
```

Request `GET /hello/EdgeBridge` on that listener. The expected JSON is
`{"message":"Hello EdgeBridge"}`. Stop the listener with Ctrl+C. To check the
published Worker locally, install the pinned workerd and run the smoke test.

```bash
npm ci --prefix "$repo/eng" --ignore-scripts --no-audit --no-fund
export WORKERD="$repo/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"
node "$repo/tests/sdk/smoke.mjs" bin/Release/net10.0/publish/edgebridge minimal
```

## Bring an existing endpoint assembly

The two launchers reference a plain application project. The [generated
application](template/App/HelloApi.cs) shares the same registrations and
handlers. The [orders launcher](orders/Program.cs) also supplies a scoped
adapter to the host's ORIGIN binding. Its application is the exact
[shared orders API](../samples/SharedApi/SampleApi.cs) that Kestrel runs.

1. Keep application registrations, middleware, DTOs and endpoints in a net10.0
   class library. The template uses a private ASP.NET framework reference,
   generated request delegates and source-generated JSON metadata.
2. Reference that project from a WebAssembly executable, following
   [Worker.csproj](template/Worker/Worker.csproj). Place the
   [profile](template/Worker/Properties/PublishProfiles/Cloudflare.pubxml)
   under the launcher's Properties/PublishProfiles directory. The launcher
   selects the SDK and RuntimeIdentifier early enough for package restore.
3. Call `WorkerHost.Configure` once from the launcher. Pass one delegate for
   service registration and a second to map the pipeline. The host owns
   `StartAsync` and the Fetch server. Do not start a socket listener here.
4. Publish locally, verify under workerd, and review the manifest and notices.
   Keep the ESM files separate. Register `mono.wasm` as a WebAssembly module.
   Use the compatibility settings in the manifest when rehearsing the build.

Only applications needing the text exchange require an ORIGIN binding.
The consumer entry does not include fixture inventory. It sends a GET to the
service binding for `/io/{key}` with 1 to 1,024 alphanumeric characters and
accepts at most 1,024 bytes of UTF-8. Requests are sequential within an
invocation. The host request token drives cancellation. The sample reports
502 for a missing binding. This is a narrow adapter for demonstrating
request ownership. It is independent of the named HTTP client binding below.

## Send HTTP through a service binding

The Worker launcher can opt in to an asynchronous primary handler for
specific factory clients. In the Worker project add this property.

```xml
<PropertyGroup>
  <EdgeBridgeHttpClient>true</EdgeBridgeHttpClient>
</PropertyGroup>
```

In the launcher's registration delegate, keep the application's original
`AddHttpClient` registrations and add the binding **after** them. For a
client named `catalog` pointing at `https://catalog.example.org/api/`,
the additional line is

```csharp
builder.Services.AddEdgeBridgeHttpClient("catalog", new Uri("https://catalog.example.org/"));
```

Import `EdgeBridge.Hosting` in the launcher. Bind `HTTP_ORIGIN` to the intended
service in the Worker deployment. The URI identifies the allowed scheme, host
and port. The service binding determines the destination. The handler keeps
an existing base path, timeout, headers and delegating handlers. It replaces
the primary handler, so review any previous primary-handler configuration.
Kestrel keeps its normal registration. Unselected clients and direct
`new HttpClient()` calls still use their original transport and can fail
under Worker overlap.

Only use selected clients within an active request. Pass the caller token to
both the send and body reads with `ResponseHeadersRead`. Always dispose the
response. All selected names share one authority and eight concurrent exchanges
per inbound request. Uploads are buffered up to 64 KiB. Reads are asynchronous,
up to 256 KiB per response. No automatic redirects, cookies or decompression.
See the [contract and local evidence](../docs/decisions/0009-owner-http.md)
before trying an existing application. Hosted qualification is still open.

## Choose the body transport

The Worker uses `base64-v1` by default. To try direct body transfer, set the following property in the **Worker** project or its publish profile. The shared ASP.NET Core endpoints and Kestrel project need no edits.

```xml
<PropertyGroup>
  <EdgeBridgeBodyTransport>binary-v2</EdgeBridgeBodyTransport>
</PropertyGroup>
```

You can also use `dotnet publish -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeBodyTransport=binary-v2`. The resulting manifest records the requested binary mode. To revert, omit the property or set it to `base64-v1` and republish. Keep each release's modules together.

For a custom entry, import the packaged Worker as a module. The option below overrides the publish setting. The optional callback reports the actual selection once during successful startup. Keep the callback synchronous and avoid throwing.

```js
import { createWorker } from './index.js';

export default createWorker({
  bodyTransport: 'binary-v2',
  onTransportSelected(mode) { console.log('EdgeBridge body transport', mode); }
});
```

The two modes share HTTP validation, request ownership and response admission. Version 2 sends owned arrays through Mono and keeps only metadata in JSON. A 64 KiB upload and a 256 KiB reply remain the limits. Input is still buffered eagerly and the reservation model still charges its conservative transfer estimate. An older host missing the required exports or advertising another version uses v1 before dispatch. A failed handshake or invocation never triggers a retry through another transport.

See the [protocol decision](../docs/decisions/0012-body-transport.md) and [authenticated comparison](../experiments/documents/transport.md). Use explicit qualification for your target runtime.

## Response admission

A Worker shares a provisional 16 MiB response budget across active requests.
One MiB is reserved for small allocations. Excess growth produces an empty
503 and leaves other requests free to finish. Budgeted bytes include scratch,
overlapping growth, snapshots and estimated transfer capacity. They exclude
application memory and outbound HTTP. See [measurements and limitations](../docs/decisions/0010-response-admission.md).

## Request timers

The pinned runtime supports awaited delays, CancelAfter, WaitAsync and
PeriodicTimer during an active request. EdgeBridge advances two internal Mono
callbacks during startup and active request turns. Keep published modules
intact, including function names. Revalidate this adapter on any runtime
upgrade. Do not rely on work running after the request or on an idle
isolate to deliver background callbacks. See the [timer decision](../docs/decisions/0008-managed-wakes.md).

## Configuration, authentication and uploads

The [configuration fixture](../experiments/configuration/README.md) shows how
to load public defaults explicitly and bind nested options. It uses synthetic
deployment values and supplies no secret provider. The Worker does not load
appsettings files automatically.

The [state checks](../experiments/state/README.md) found that the tested ASP.NET
Core authentication cookie cannot be issued or read on this Worker build.
The framework Data Protection provider requires AES support unavailable here.
Keep features that depend on that cookie disabled. The SDK offers no automatic
authentication fallback. In-process caches and rate limits are per isolate.

The 64 KiB inbound limit applies to the complete multipart request. For gzip,
set the expanded limit in the application and register the decompression
middleware explicitly. See [upload and rewind checks](../experiments/hosting/README.md#verify-decompression-multipart-binding-and-rewind).

## Application policy and JSON

The Worker uses `WebApplication.CreateEmptyBuilder`. Supply configuration
explicitly in the first `WorkerHost.Configure` delegate. The SDK reads
`AllowedHosts` once at startup. For example, both launchers can share this
registration.

```csharp
builder.Configuration["AllowedHosts"] = "api.example.org;internal.example.org";
builder.Services.AddHelloApi();
```

With a configured list, ASP.NET Core checks the effective Host before routing.
Include every intended public and service-binding authority. With no setting
the SDK adds no filter. An explicitly empty list fails startup. A missing
Host uses the Fetch URL authority. An empty Host that reaches
the configured filter is rejected. The pinned workerd service binding drops
empty Host fields, so that path checks the URL authority instead. Do not
rely on implicit appsettings loading or forwarded headers. Configure any proxy trust explicitly. The SDK preserves
application middleware, including compression. A response carrying
Content-Encoding must already contain the encoded bytes.

The template's generated JSON context includes Greeting, ProblemDetails and
HttpValidationProblemDetails. Existing applications should register these
types if they use the corresponding results. Register request and response
DTOs and any runtime types in extension data using `[JsonSerializable]`.
Prefer named DTOs for results. To reproduce missing metadata locally, set
`<JsonSerializerIsReflectionEnabledByDefault>false</JsonSerializerIsReflectionEnabledByDefault>`
in the Kestrel executable's project and exercise the same route. Always
test the published Worker as well.

Review the [hosting boundary](../docs/decisions/0006-hosting-boundary.md)
for endpoint body limits, buffered error handling and reservation costs.

## Packages and upgrades

| Package | Contents |
| --- | --- |
| EdgeBridge.AspNetCore | The versioned Fetch server assembly |
| EdgeBridge.Runtime.Mono | Managed entry and scheduler sources, runtime JS modules |
| EdgeBridge.Cloudflare | Provider entry, Fetch conversion and request dispatch integration |
| EdgeBridge.Sdk | Exact dependencies on the other three, MSBuild targets, validator and packer |

Reference only EdgeBridge.Sdk in the executable. JS exports are generated in
the launcher's assembly. The worker resolves that assembly from validated
boot data and runs its entry point once. The sample-specific comparison
drivers and demo origin are excluded. Microsoft runtime binaries come from
the installed toolchain and restored runtime pack.

Use a new local feed version on each change. Run `bash sdk/pack.sh
0.4.0-alpha.2 "$lab/feed"` at the repository root and update the
EdgeBridge.Sdk reference in Worker.csproj. Publish again. To scaffold
directly against another build, pass `--edgebridgeVersion 0.4.0-alpha.2`
to the template. The test upgrade changes package versions within the same
pinned Microsoft SDK. Any new .NET toolchain needs a separate compatibility
review against [the loader checks](../docs/decisions/0003-loader-and-startup.md).

## Inspect the published Worker

Enable the report in the Worker project or Cloudflare publish profile.

```xml
<PropertyGroup>
  <EdgeBridgeCompatibilityReport>true</EdgeBridgeCompatibilityReport>
</PropertyGroup>
```

For a single run, pass the property to the publish command.

```bash
dotnet publish -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeCompatibilityReport=true
```

The packaged inspector runs locally after packaging. It prints JSON call counts,
flags [options and context construction sites](../tools/compatibility/README.md#options-and-context-lifetime)
on possible paths, inventories [object contracts](../tools/compatibility/README.md#object-contracts),
reports [writer-only dependencies of generated readers](../tools/compatibility/README.md#reader-metadata),
and writes a redacted report to
`$(IntermediateOutputPath)edgebridge-compatibility.json`, typically
`obj/Release/net10.0/edgebridge-compatibility.json`. The report and inspector
remain outside both the publish directory and the Worker. Treat the report as
private build output. Compare `artifact.sha256` to the SHA-256 of the exact
`manifest.json` before using any saved result.

Findings are advisory. A failed requested inspection fails the publish command,
even if packaging already produced a bundle. Use results only from a successful
run. Disabling or omitting the property skips inspection and removes a previous
SDK report at the same intermediate path on the next successful Worker publish.
Use a separate intermediate directory per concurrent configuration.

This checks the final artifact only. The [standalone report](../tools/compatibility/README.md)
can also read a build log, resolve private symbols or match deployment evidence.
[Route capability policy](capabilities.md) stays independent and runs before packaging.

## Diagnostics and recovery

| Diagnostic | Action |
| --- | --- |
| EB001 | Select .NET SDK 10.0.405. A missing SDK may stop the CLI before target evaluation. |
| EB002 | Check the WebAssembly SDK, net10.0, browser-wasm and runtime 10.0.16. |
| EB003 | Install the matching ASP.NET Core shared framework or set AspNetShared to its implementation directory. |
| EB004 | Restore the Cloudflare profile and its EdgeBridgePublish property. |
| EB005 | Remove the native dependency, thread or AOT requirement. |
| EB006 | Omit PrivateAssets on the SDK reference or explicitly allow Publish when it is private. |
| EB007 through EB009 | Check the [route profile and required capabilities](capabilities.md). |
| EB010 | Set EdgeBridgeCompatibilityReport to true or false. |
| EB011 | Check the packaged inspector, the completed Worker and write access to a private intermediate directory outside the publish tree. |
| EB012 | Set EdgeBridgeBodyTransport to base64-v1 or binary-v2, or leave it unset. |
| Changed SDK input | Compare the pinned loader, runtime and boot data before updating the adapter. |
| Modified output | Keep your changes and choose a fresh directory with `-p:EdgeBridgeOutput=...`. |

A repeat publish can replace a generated bundle for the same assembly only
if its module inventory and hashes match its old manifest. The packer stages
the replacement beside the destination and retains the old directory if
rollback fails. Use separate destinations for simultaneous builds. Package
checks identify known incompatible inputs. They cannot establish that an
arbitrary NuGet dependency is safe after trimming or supports WebAssembly.

## Reproducible checks

Run `bash tests/sdk/run.sh` from the repository root with WORKERD set as
above. The harness stages two local versions and the pinned Microsoft tool
packages. The consumer restores with a fresh cache from only that local feed.
It runs Kestrel, publishes twice, upgrades in place and runs both workerd
modes. It also checks diagnostic controls, preserved output, the orders
assembly, a missing binding, upstream failures, TCP resets and recovery.
The full `bash eng/verify.sh` includes this suite.

Publishing a package, deploying a Worker or tagging a release is separate.
Review [the HTTP subset](../docs/decisions/0004-bounded-http.md),
[request ownership](../docs/decisions/0002-request-ownership.md) and
[redistribution notes](../THIRD-PARTY-NOTICES.md) before sharing output.
