# One ASP.NET Core API, two launchers

The same `SharedApi.dll` owns the endpoint definitions, source-generated JSON
contracts, middleware, scoped service and error handler. It has no reference to
EdgeBridge, Cloudflare or JavaScript. The test compares the **actual assembly
bytes before trimming** from both builds and fails on a mismatch. The Worker
then trims the assembly and packages it as WebCIL.

| Project | Host-specific work |
| --- | --- |
| `SharedApi` | None. Registers the API through `AddSampleApi` and `MapSampleApi`. |
| `Kestrel` | Uses the .NET shared framework and listens on a loopback port selected by the OS. |
| `Worker` | Starts a WebApplication with the reusable `FetchServer`, advances each request through Start and Tick, and connects cancellation to Fetch. |

## Build the solution

Run `dotnet build EdgeBridge.slnx -c Release` at the repository root. The sample uses the SDK’s in-process WebAssembly tasks by default to support build environments that restrict local IPC. After NuGet restores the tool packages, MSBuild can load the task overrides. To use the ordinary out-of-process task host on a machine that supports it, pass `-p:InProcessWasm=false`. The comparison script accepts `IN_PROCESS_WASM=0` for the same option.

## Run both

From the repository root, install the prerequisites from the top-level README
and run the following command. The script uses the indicated `WORKERD` binary
or the pinned installation in `eng/node_modules`. It needs permission to
bind an ephemeral TCP port on `127.0.0.1`.

```bash
bash tests/compatibility/run.sh
```

The runner restores both launchers in a temporary directory, validates the SDK
outputs and packages the full module graph through the [SDK packer](../docs/decisions/0003-loader-and-startup.md).
It compares the stock and adapted loaders and tests overlapping cold starts and failure recovery.
The Worker test runs via a local workerd service binding. For a manual native
run, use `dotnet run --project samples/Kestrel` and request
`/api/reverse/Mixed42` on the printed URL.

## Worker I/O and cancellation

The same build also runs the [ownership comparisons](../tests/request-isolation/README.md)
and [TCP disconnect checks](../tests/disconnect/README.md). The Worker supplies a
scoped `ISampleIo` backed by its `ORIGIN` service. `GET /api/io/{value}` awaits
the origin headers, yields in managed code, then reads the response body.
The Kestrel launcher has no such binding and returns 501 on this route.
`GET /api/completion-fault` deliberately throws from a completion callback.
These routes are outside the eight-case comparison.

## What counts as a match

A successful comparison emits a `PARITY_MATRIX=` JSON line with the normalized results for each host and explicit unsupported areas. The machine-readable case list is `tests/compatibility/corpus.json`. Both
runners use the same collector. The comparison checks the expected status,
JSON content or empty body, Content-Type and Allow header on each host,
then compares each normalized result directly. The successful JSON responses
include a scope ID. It must match the middleware header on that host. IDs are
local, so the cross-host comparison excludes only that identity. Each service
instance logs its own disposal. The runner matches those events to all response
scope IDs, including the 404, 405 and handled exception.

The sample intentionally covers only bodyless requests, simple ASCII paths
and buffered UTF-8 responses. The POST case checks method rejection. It does
not test reading a POST body. The Worker currently rejects query strings and
request bodies, and synthesizes scheme and protocol. It lacks general header
and request-target mapping, full response lifecycle callbacks,
streaming, backpressure and production limits. The sample is a local parity
test. Hosted parity and deployment of this sample are separate experiments.
