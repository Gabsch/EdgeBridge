# 0009. Keep HTTP exchanges with their Worker invocation

**Decision, 28 December 2026.** Offer an opt-in primary handler for named clients from IHttpClientFactory. Keep the existing application registrations and delegating handlers. Route each selected send through one configured service binding. Keep the sequential, small-text IWorkerOrigin protocol separate. See [SDK setup](../../sdk/README.md#send-http-through-a-service-binding).

## Two independent failures

The [earlier experiment](../../experiments/hosting/README.md) lost a two-second client timeout and observed cross-request I/O errors. After the [timer change](0008-managed-wakes.md), the unmodified browser transport canceled on time in both local Worker configurations. It still failed under overlap. Twelve waves of eight calls to a synthetic origin returned the following results on Linux x86-64 with .NET SDK 10.0.405, Mono and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12.

| Transport | Kestrel | workerd | workerd with Node compatibility |
| --- | ---: | ---: | ---: |
| [Default, streamed](../../experiments/hosting/browser-http.jsonl) | 96/96 | 4/96 | 5/96 |
| [Binding, streamed](../../experiments/hosting/bound-http.jsonl) | 96/96 | 96/96 | 96/96 |
| [Binding, GetStringAsync](../../experiments/hosting/bound-simple.jsonl) | 96/96 | 96/96 | 96/96 |

Kestrel always uses its ordinary transport. The Worker comparison changes the launcher and destination wiring. Each build compares the shared API assembly before trimming. All other browser results in this run were explicit ownership exceptions. Counts depend on scheduling.

A first version routed the fetch and reader to their owner but returned a JavaScript promise from the import. Exactly 48 calls still canceled in each Worker mode. The runtime warned that the request that created the promise had already finished. A continuation can enter JavaScript on another invocation's stack. Both I/O and delivery of its result have lifetimes.

## One exchange

1. The [pooled handler](../../src/EdgeBridge.Runtime.Mono/OwnerHttp.cs) resolves the current scoped identity at send time. The launcher captured it before application code could change TraceIdentifier. A send reserves capacity before buffering any upload.
2. Mono stores a managed completion source keyed by owner and exchange. A synchronous import posts plain data to the [owner mailbox](../../src/EdgeBridge.Runtime.Mono/dispatch.mjs). No promise, fetch, reader or abort controller is created on the posting stack.
3. On its next turn the original invocation [opens or reads](../../src/EdgeBridge.Cloudflare/outbound.mjs) the HTTP_ORIGIN binding. Only this invocation touches its host objects. It collects completions for delivery through HttpReply on the owner loop. The task resumes asynchronously. A failure is distinct from an empty end-of-stream reply.
4. Headers and status arrive first. Each asynchronous read requests at most 32 KiB across the bridge. Only one read per response may be outstanding. A stream cannot be read from a different scope. Disposing an unread response marks its exchange for cancellation. At the next turn the owner closes canceled exchanges before issuing replacements. Successful EOF releases capacity without signaling an abort.
5. The owner closes remaining exchanges on disconnect, dispatch timeout or exit. Pending operations fail, completed jobs are removed and late replies are ignored. The managed scope clears any abandoned waits. Calls must still be awaited and responses disposed by the application.

## Contract

- A single trusted service binding is the destination. All selected clients use the same configured HTTPS authority. HTTP is allowed only for localhost, 127.0.0.1 and [::1]. The handler rejects credentials in URLs, fragments, other authorities, Host overrides and transport headers. There is no fallback to global fetch. Unselected clients still have their original behavior. Restrict other egress in the host if needed.
- Asynchronous GET, HEAD, POST, PUT, PATCH, DELETE and OPTIONS are supported. GET and HEAD cannot have request content. The absolute URI budget is 8,192 UTF-8 bytes. Each header block has at most 100 fields and 16 KiB including delimiters. Fetch normalization applies. Response status codes, including redirects and errors, reach the application. Redirect handling and retries are application choices.
- Each inbound request can have eight exchanges across all selected names. Uploads are buffered up to 64 KiB. Responses are read on demand up to 256 KiB. Supplied lengths must agree with the bytes. HEAD and 304 can describe the size of an absent representation. No automatic cookies, decompression, duplex uploads, trailers, protocol negotiation, sockets, WebSockets or synchronous reads. Non-identity content encodings fail. These per-exchange bounds do not establish an aggregate memory budget (#28).
- With ResponseHeadersRead, HttpClient.Timeout covers the send through response headers. Pass a cancellation token to each body read. A separate Worker deadline covers the invocation. No detached tasks or background I/O.

## Verification

Run the [reproduction commands](../../experiments/hosting/README.md#verify-the-opt-in-http-client-binding). The streamed binding comparison and [strict checks](../../experiments/hosting/verified-http.jsonl) run in CI. The strict test blocks ambient fetch, uses a single loopback origin, and gives every application request the same diagnostic identifier. It checks bytes and metadata, simultaneous calls, admission and reuse, retries, deadlines, early disposal, disconnects, and recovery under both dispatch policies. The final five counters are owners, queued inventory jobs, running inventory jobs, managed requests and HTTP exchanges.

The strict run disposed all 45 tracked Kestrel scopes and all 48 per Worker process. Each Worker saw 65 origin calls, six early closures, two client resets, one expected dispatch timeout, no retirement and five zero counters at exit.

Only local Kestrel and the two pinned workerd configurations are covered. This is not a qualification of arbitrary browser networking, hosted Workers or ChatGPT Sites. Verify service binding availability, cancellation, limits and deployment behavior on each intended host before adoption.
