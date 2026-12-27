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

## Try a JSON order

With Kestrel running, substitute its printed loopback address for the value of BASE_URL.
The same route works on the Worker.

```bash
curl -i "$BASE_URL/api/orders" -H 'Content-Type: application/json' --data '{"product":"München | 東京","quantity":2}'
```

[SampleApi.cs](SharedApi/SampleApi.cs) registers a single MapPost handler.
ASP.NET binds CreateOrder from JSON, injects a scoped IOrderService and supplies
the request cancellation token. The [service](SharedApi/Orders.cs) validates the order, awaits a scoped
inventory client with the original cancellation token, checks stock and returns
a fresh receipt. Expect 201, an ID in the JSON body and the same ID in the Location
header. The example creates no durable data. There is no order lookup route.
The project enables request delegate generation and uses generated JSON
metadata so both launchers can share the same application after trimming.

## One asynchronous dependency

Try `Limited` with quantities 2 and 3. The first request returns 201. The
second returns 409. `SoldOut` has no stock, `Unavailable` simulates an upstream
503, and `Malformed` returns an invalid count. Both dependency faults yield
502. Each request asks the same synthetic catalogue, without decrementing it.
Invalid orders fail before the inventory operation.

`InventoryClient`, `OrderService`, the POST handler and its middleware are
identical across launchers. The application passes the injected
`CancellationToken` through the entire call. Only `ISampleIo` varies.
The sample uses a bounded transport for a single sequential lookup, not a
general outbound HTTP provider. Keys are UTF-8 product names encoded as
hexadecimal after a fixed prefix. Only use synthetic data for this experiment.

- Kestrel uses HttpClient on loopback with redirects disabled and reads the
  body after the headers. By default a separate branch on that listener serves
  sample inventory. The disconnect harness supplies a separate loopback origin.
- The Worker posts the key into its request's mailbox, awaits headers, yields
  in managed code and asks the same owner to read the response body. An ORIGIN
  service takes precedence over the built-in synthetic inventory fixture.
  Both transports cap the body at 1,024 bytes.
- The private Site uses the same Worker with an instrumented origin. Its
  diagnostic routes are separate from the shared application.

The [TCP harness](../tests/compatibility/cancel.mjs) starts both launchers
against a controlled HTTP origin. It interrupts A first before headers, then
in a separate run while reading an incomplete response. In each run B is
already reading a different response. The harness observes the upstream
connection closing, both managed cancellation logs, and disposal of A before
releasing B's last byte. B needs both bytes to satisfy its order. It and a
fresh recovery request must each return 201. It verifies all created scopes,
and the Worker observer also checks for pending operations. The
[ownership](../tests/request-isolation/README.md) and
[disconnect](../tests/disconnect/README.md) tests cover other failure stages.

## What counts as a match

A successful comparison emits a `PARITY_MATRIX=` JSON line with the normalized results for each host and explicit unsupported areas. The machine-readable case list is `tests/compatibility/corpus.json`. Both
runners use the same collector. The comparison checks the expected status,
JSON content or empty body, Content-Type and Allow header on each host,
then compares each normalized result directly. Reverse and I/O responses include a scope ID that must match the middleware header.
Order IDs must be unique and match Location. The comparison normalizes these
process-local values after validation. It also checks repeated query values,
two separate cookies, binary round trips and HEAD metadata. Each scoped
service logs its own disposal. The runner matches all disposal records to
response scope IDs, including the 404, 405 and handled exception.

See [HTTP v1](../docs/decisions/0004-bounded-http.md) for wire semantics, limits,
failure behavior, cancellation, lifecycle and the remaining unsupported features.
The [hosted comparison](../docs/results/http-v1.json) is a separate observation.
