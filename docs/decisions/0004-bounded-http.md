# 0004. A bounded HTTP contract for Fetch and ASP.NET Core

**Status** Experimental, 27 December 2026. See the [three-host observations](../results/http-v1.json).

The [hosting boundary](0006-hosting-boundary.md) extends this decision for the SDK and maintained sample, including encoding, request limits, response reservations, host filtering and aborts.

## Regression first

POST to the GET-only `/api/reverse/valid` must reach endpoint routing and return 405 with `Allow: GET`. On the earlier sample a POST without a body passed the service-binding test. The same method with `Content-Length: 0` exposed a non-null stream, which the adapter rejected with 501. The [wire test](../../tests/http/wire.mjs) reproduced this in workerd before the fix. It now covers absent framing, explicit zero and the empty chunked terminator over HTTP/1.1.

## Boundary

The [Fetch codec](../../src/EdgeBridge.Cloudflare/http.mjs) runs on the request's owner. Only after admission does it inspect the target, check headers and read bytes. The entire read counts toward the request deadline. A disconnect cancels the reader. A request rejected during validation never enters the managed application. The dispatcher calls `Start(id, wire)`, then ticks the request's own scheduler. The completion crosses back as a single JSON record. JSON property names are camel case. The [C# records](../../src/EdgeBridge.AspNetCore/FetchServer.cs) use generated System.Text.Json metadata so trimming can keep the required types.

| Field | Contract |
| --- | --- |
| `version` | Integer 1 in both directions. Reject other versions. |
| `method`, `scheme` | Fetch method and URL scheme without the colon. The protocol is a synthetic HTTP/1.1 because Fetch does not expose the original connection here. |
| `rawTarget` | Origin-form path and query as exposed by the Fetch URL. A host may already have normalized it. Fragments are excluded. |
| `pathBase`, `path`, `queryString` | Optional configured prefix on a segment boundary, remaining decoded path with escaped slashes preserved, and raw query including its leading question mark. ASP.NET parses repeated query keys. |
| `headers` | Field names to arrays of strings. Keep the values Fetch provides. A combined value cannot recover original line boundaries. Never split arbitrary comma-bearing fields. Response Set-Cookie values are appended individually. |
| `body` | Base64 for a byte array in both directions, including an empty string for zero bytes. JSON encoding of application content remains the application's decision. |
| `canHaveBody` | Request body detection for ASP.NET binding. True for nonempty bytes or chunked transfer framing. A stream object alone says nothing about payload length. |
| `status` | Final response status 200–599. HEAD, 204, 205 and 304 suppress payload bytes. |
| Cancellation | The existing invocation ID, signal and managed token remain live outside the message. An abort during dispatch calls Cancel on that ID. |

The old `runtime/` experiment is frozen. Its diagnostic protocol is separate from the shared sample. The current [Worker launcher](../../samples/Worker/Program.cs) calls the custom server, which provides request, body detection, body size, response, lifetime and trace features to `IHttpApplication`.

## Budgets and errors

| Default | Limit and behavior |
| --- | --- |
| Request | 65,536 bytes. Reject a declared excess before pulling the stream. Count every chunk before copying. Stop at the first excess with 413. Reject inconsistent lengths with 400. |
| Response | 262,144 bytes. A common PipeWriter bounds committed and unflushed data across Stream and BodyWriter. The SDK and sample allow a separate 786,432-byte temporary reservation. Larger requests for space can still fail. Failure returns 500 without partial output. |
| Headers | 100 exposed fields and 16,384 UTF-8 bytes including field separators per direction. Excess request headers give 431. Excess response headers fail with 500. |
| Target | 8,192 UTF-8 bytes. Exceeding it gives 414, malformed path escapes give 400 and a path outside the configured mount gives 404. |
| Admission | 64 active invocations including uploads, 10 seconds per request and one additional second to finish cancellation cleanup. See [request ownership](0002-request-ownership.md). |

Configure `createWorker({ maxRequestBytes, maxResponseBytes, maxHeaderBytes, maxTargetBytes, pathBase })` for the provider. The `FetchServer` constructor independently accepts request, response, header byte and header count limits. The stricter layer wins. To raise a common limit, change both. These limits apply per message. The wire record, base64 expansion, intermediate buffers and concurrent requests also consume memory.

## Lifecycle

StartAsync, a flush, the first asynchronous stream write or final completion runs OnStarting callbacks in reverse registration order before freezing headers and setting HasStarted. The adapter buffers the response until managed completion. A failed operation discards its partial reply. OnCompleted callbacks run in reverse order even after errors, including the callback that disposes ASP.NET's request services. A failing callback cannot skip earlier registrations. The server calls DisposeContext in a finally block. The [managed suite](../../tests/http-server/Program.cs) checks success, late mutation, aborts, faults, synchronous and asynchronous disposal, header limits and both response writers.

## Deliberate limits

- No live response streaming, WebSockets, raw connections, CONNECT, upgrades, trailers or file transfer. The codec rejects exposed upgrades, CONNECT, trailers and unsupported transfer codings with 501. A host may reject them first. DisableBuffering and SendFileAsync throw. Unsupported response metadata or failed callbacks yield 500.
- Connection-specific request fields are stripped. The adapter cannot restore original header casing, duplicate lines combined by Fetch, remote addresses, original transport version or unnormalized URL octets.
- Synchronous blocking I/O, arbitrary detached work and parallel host imports are outside this single-threaded contract. The sample's separate origin fixture consumes its own response as text. It is not a general outbound client.
- The demo creates ephemeral receipts. It has no order store, lookup endpoint, user authentication model or production capacity claim.

## Reproduction and evidence

Run `bash eng/verify.sh` using the [pinned prerequisites](../../README.md). The [18-case corpus](../../tests/compatibility/corpus.json) runs on Kestrel and workerd with and without Node compatibility. The HTTP listener tests also reject known and mid-stream excesses before a managed scope is created. The [redacted matrix](../results/http-v1.json) records an additional run on a private ChatGPT Site with the same application source and verified pre-trim shared assembly. Local tests replayed the extracted deployment archive and matched its managed module ID to two live challenges. CI has no deployment credentials and does not repeat that observation.
