# EdgeBridge

**Run an ASP.NET Core pipeline inside a Cloudflare Worker using Mono WebAssembly.** Cloudflare handles HTTP and TLS. A small JavaScript entry point passes a request into a custom C# `IServer`. ASP.NET Core runs middleware, endpoint routing and scoped dependency injection. The sample uses the .NET 10 `browser-wasm` target on the server. No Kestrel process or client-side .NET download is needed.

## Start here

Use the [local SDK quick start](sdk/README.md) to create a project with
`dotnet new edgebridge`. The two launchers share one ASP.NET Core application.
In the Worker launcher, run the following command after installing the local packages.

```bash
dotnet publish -c Release -p:PublishProfile=Cloudflare
```

This produces an inspectable Worker module directory and manifest. Deployment
is separate. The SDK is experimental and has no public NuGet release.

- [Hosting boundary](docs/decisions/0006-hosting-boundary.md) explains application policy, provider responsibilities, memory limits and intentional differences from Kestrel.
- [Configuration](experiments/configuration/README.md) compares default and empty builders. The Worker needs explicit configuration. [Cookie and process lifetime checks](experiments/state/README.md) found that the pinned Worker cannot initialize the framework Data Protection provider used for the authentication cookie.
- [Application compatibility report](tools/compatibility/README.md) inspects compiled DLLs and trimmed Worker bundles for JSON metadata gaps, framework dependencies, build diagnostics and route evidence. Run it offline or [enable it during publish](sdk/README.md#inspect-the-published-worker) with `EdgeBridgeCompatibilityReport=true`.
- [Compatibility experiments](experiments/hosting/README.md) cover the [managed timer regression](docs/decisions/0008-managed-wakes.md) and an [opt-in HttpClient handler](sdk/README.md#send-http-through-a-service-binding). The default browser transport still fails under overlap. The inventory binding has separate ownership and cancellation checks. The experiments also cover gzip input, multipart forms and request rewind.
- [Measurements and preview decision](benchmarks/README.md) compares JavaScript, direct Mono and the SDK template on one JSON route, with a separate hosted sample. Use the source for experiments. A package preview is on hold.
- [Roadmap](ROADMAP.md) covers the v0.1 workstreams and the path to a preview. The [architecture decision](docs/decisions/0001-fetch-host.md) explains the hosting and runtime boundaries.
- [Shared application](samples/README.md) runs one ASP.NET Core API through Kestrel and the Worker. The [25-case comparison](docs/results/portability.json) includes a shared JSON orders endpoint backed by an asynchronous inventory client. The build compares the shared assembly bytes before trimming.
- [Cancellation evidence](docs/decisions/0005-portable-inventory.md) distinguishes local TCP resets, controlled same-isolate cancellation and observed hosted client disconnects.
- [Opt-in binary transfer](sdk/README.md#choose-the-body-transport) moves body bytes between JavaScript and Mono using owned arrays. The default remains Base64. Both paths use the same ASP.NET Core pipeline and request limits.
- [HTTP v1](docs/decisions/0004-bounded-http.md) carries bounded request and response bytes, raw targets, headers and query strings. See the [Kestrel, workerd and private Sites results](docs/results/http-v1.json).
- [Request isolation](docs/decisions/0002-request-ownership.md) gives each Worker invocation its own managed continuation queue and host I/O. Local workerd checks cover identical concurrent requests, real TCP resets, callback failure and recovery. The [earlier failure](tests/isolation/README.md) remains reproducible.
- [Loader and startup](docs/decisions/0003-loader-and-startup.md) explains the single import added to the SDK loader, the unchanged native and runtime scripts, and how the Worker recovers from a transient startup failure.
- [Hosted results](evidence/qualification/README.md) compare independent private Cloudflare Workers and ChatGPT Sites runs with their local builds.
- [Direct Workers rehearsal](deploy/cloudflare/README.md) validates the original seven modules and a pair of responses. A dry run performs no deployment.

### Run all development checks

Use a stock .NET SDK 10.0.405, Node 24.24.0, npm, Python 3.11 or newer, tar and GNU coreutils on Linux x64. The Kestrel test opens an ephemeral loopback listener. Package restore needs network access on the first run. No cloud account is required.

```bash
npm ci --prefix eng --ignore-scripts --no-audit --no-fund
bash eng/verify.sh
```

GitHub Actions also builds `EdgeBridge.slnx` before it runs this script. It installs and upgrades the local SDK in a disposable consumer and checks startup behavior, the original experiments, the SDK and deployment inputs, overlapping service-bound requests, the failing control and the two launchers. It leaves local rehearsal output in the ignored `deploy/cloudflare/dist/` directory. For the application comparison, scheduling, disconnect, cold-start and stock loader checks, set `WORKERD="$PWD/eng/node_modules/@cloudflare/workerd-linux-64/bin/workerd"` in the environment when invoking `bash tests/compatibility/run.sh`.

## Original hosted experiment

On 27 December 2026, the owner ran the integrated prototype on a private ChatGPT Site backed by Cloudflare. For `ChatGPT`, the server-rendered page showed `TPGTAHC` from C# and `7TPGTAHC` after asynchronous interop. The ASP.NET Core endpoint also returned `7TPGTAHC`, with status 200 and scope 3 disposed once. The displayed application module ID matched the local replay of the archived deployment.

| Evidence | Scope |
| --- | --- |
| [Hosted observation](evidence/hosted-verification.json) | One manually observed result. The log query returned no events. The Site stays private. |
| [Local burst tests](evidence/site-burst.txt) | 512 requests in two workerd configurations, in batches of 32. Each scope was distinct within its run and disposed once. |
| [Negative control](evidence/archive-negative.txt) | Removing the managed application resource from a local copy caused HTTP 500. |
| [Deployment manifest](evidence/site-build.json) | Seven modules, 65 managed resources, no Kestrel assembly. |

Run `node evidence/check.mjs` to check the consistency of those records offline. To execute the code yourself, follow the quick start below. The original hosted lab supported a narrow GET surface, with a buffered response and an experimental Mono scheduling workaround. A later [direct Workers run](evidence/qualification/README.md) reproduced the Lab and exercised Orders through a private service binding. Hosted load and general outbound network I/O remain unverified. The later inventory experiment tested inbound cancellation separately.

Read the [product brief](docs/EdgeBridge-brief.md) and [experiment protocol](docs/experiments.md). The optional comparisons in `controls/` run independently of the primary build in `runtime/`.

## Reproduce only the original lab on Linux x64

Start in the root of a clean checkout or extracted archive. The verified combination was the full .NET SDK 10.0.405, the included ASP.NET Core 10.0.16 shared framework, Node 24.24.0 and workerd 1.20261217.1. Use a stock SDK without optional WASM workloads for the baseline. Make sure dotnet, node and npm are on PATH. The SDK needs package restore access to NuGet on the first run. If dotnet is a shim, set DOTNET_ROOT manually to the directory that holds the SDK and shared folders.

```bash
npm install --prefix .devtools --no-save --package-lock=false --ignore-scripts @cloudflare/workerd-linux-64@1.20261217.1
bash test.sh
```

This runs the offline checks, the 44-byte WebAssembly control and clean builds of the integrated and Mono-only projects in temporary directories. The final line should read `Both builds passed.` If you already have workerd installed, set `WORKERD` to its absolute path and skip the npm command.

To retain the integrated build for inspection, run these steps from the repository root after installing workerd.

```bash
export DOTNET_ROOT="${DOTNET_ROOT:-$(dirname "$(readlink -f "$(command -v dotnet)")")}"
export WORKERD="${WORKERD:-$PWD/.devtools/node_modules/@cloudflare/workerd-linux-64/bin/workerd}"
export IN_PROCESS_WASM=1
cd runtime
bash run.sh
node verify-modules.mjs
node negative.mjs
bash burst.sh
```

`run.sh` restores, publishes and tests the project. The test runner checks the selected build mode explicitly. `verify-modules.mjs` compares the seven modules against the manifest generated by that build. Rebuilds can have different application IDs and hashes from the hosted snapshot. `IN_PROCESS_WASM=1` runs the SDK tasks in MSBuild in environments that restrict local IPC. A conventional machine can also try the standard task host by omitting the variable. Tests run on local service bindings and require no account or external Worker URL.

The smoke suite should print two PASS lines, one in each compatibility configuration. The negative control should report a rejected boot with HTTP 500 in a separate temporary directory. The burst test should report 256 distinct scoped services per configuration. An unexpected result is a failed reproduction. Save the SDK, V8 and workerd versions and the first exception.

For the minimal Mono experiment, repeat in a **second clean extraction**, with `MONO_ONLY=1 bash run.sh` instead. Skip the burst test there. The Mono-only configuration deliberately excludes `Server.cs` and the ASP.NET Core references. Independent local runs are recorded in `evidence/`.

## What to inspect

| Question | File |
| --- | --- |
| Where does the C# calculation happen? | `runtime/Probe.cs` |
| Where do routing, DI, middleware and context disposal run? | `runtime/Server.cs` |
| What work does JavaScript do? | `runtime/worker.mjs`, `runtime/page.mjs` |
| How does the precompiled runtime enter the Worker? | `runtime/pack.mjs` |
| What does the test actually assert? | `runtime/test.mjs`, `runtime/burst.mjs`, `runtime/negative.mjs` |
| Is the native runtime authentic? | `runtime/pack.mjs` checks the pinned Microsoft runtime SHA-256 and Mono export |
| Can I compare with an existing library? | `controls/browser-poc` and `controls/aspnet-poc` pin Workers 0.2.0 |
| Which files were shipped? | `evidence/site-build.json` lists module hashes, sizes and managed files |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [issue guide](docs/first-issues.md). A useful contribution is a new shared HTTP case that exposes a compatibility gap or a deterministic cancellation scenario. Use synthetic inputs and keep test deployments access-controlled. The adapter is experimental and cannot safely serve arbitrary HTTP traffic.

## License

Original contributions are available under the [MIT license](LICENSE). See [third-party notices](THIRD-PARTY-NOTICES.md) for the Microsoft runtime, build tools and optional Workers 0.2.0 comparisons. The source distribution excludes generated binaries, credentials and private deployment settings.
