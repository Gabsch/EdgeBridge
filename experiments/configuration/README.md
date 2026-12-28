# Configuration and host defaults (#30)

Run from the repository root with the [pinned development tools](../../README.md#run-all-development-checks).

```bash
bash experiments/configuration/run.sh
```

The check packs the SDK from this checkout, creates a fresh offline consumer and compares the shared application DLL before trimming. All listeners use loopback. The fixture generates public values after publishing. It prints only named cases and outcomes. No login, database or credentials are needed.

## Inventory before application registration

These are registration counts and ordered configuration sources on Linux x86-64, .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12. The two native builders receive the same arguments and process environment. Only the full builder runs Kestrel. The Worker launcher uses the SDK's empty builder, with its server already registered.

| Observation | Native CreateBuilder | Native CreateEmptyBuilder | EdgeBridge Worker |
| --- | --- | --- | --- |
| Environment precedence tested | Command line, then DOTNET_ENVIRONMENT, then ASPNETCORE_ENVIRONMENT | Command line, otherwise Production | Production |
| Content root | Working directory | Working directory | `/` |
| Web root with physical wwwroot present on disk | wwwroot | wwwroot | Absent |
| ILoggerProvider | Console, Debug, EventSource | None | None |
| IServer registrations | 1 | 0 | 1 |
| IStartupFilter registrations | 2 | 0 | 0 |
| IConfiguration, ILoggerFactory, IHttpContextFactory | 1 each | 1 each | 1 each |
| IHttpContextAccessor | 0 | 0 | 0 |
| Automatic JSON sources | 4 with reload | None | None |

The native default source order is memory, ASPNETCORE_ variables, memory, DOTNET_ variables, optional arguments, four JSON files, unprefixed environment variables, optional arguments again and the chained source. The JSON files are `appsettings.json`, `appsettings.{Environment}.json`, `{Application}.settings.json` and `{Application}.settings.{Environment}.json`. A conflicting key selects the final JSON file, then the environment override, then the command-line override as each is supplied. The empty builders have two memory sources, arguments if supplied and the chained source. The Worker receives no arguments. The test captures the native defaults before clearing log providers for the disposable server.

## Explicit Worker configuration

1. Embed only public defaults. The shared assembly loads [settings.json](settings.json) using AddJsonStream.
2. Select deployment values explicitly. Kestrel reads two synthetic process variables. The [test wrapper](check.mjs) selects only two public workerd text bindings, exposes them to the [Worker launcher](Worker.cs) during startup and clears the test globals on host readiness. The public connection string is a mock value. This test-only mechanism is unsuitable for secrets. A production integration still needs a reviewed host-specific secret provider.
3. Register deployment keys and then application overrides using AddInMemoryCollection. The [application](Inventory.cs) checks precedence at each layer and uses source-generated options binding. The same code checks GetConnectionString, an absent connection, an asset-only entry, nested options and a per-request IOptionsSnapshot.
4. Keep host policy explicit. The fixture sets AllowedHosts and requires HTTP 400 for another host. Synthetic forwarding headers must leave the host, scheme and client address unchanged. No request chooses a configuration provider.

Kestrel observes atomic replacement of the physical appsettings file. The Worker never reads that file. Treat the embedded asset and selected Worker bindings as startup configuration for that runtime. Use a fresh deployment to change them. Worker file watching, dynamic binding reload and secret rotation are outside this experiment.

## Local results

The [saved run](verified.jsonl) covers three native precedence cases and both workerd modes. Each Worker mode uses two fresh deployments of the same bundle with different public values and a third with the required bindings missing. Missing values produce an empty 503. Each successful process holds eight owners at a common barrier and verifies an independent options mutation per owner, an unchanged singleton and a clean subsequent request. No hosted environment was exercised.
