# 0006. Divide HTTP responsibilities at the Fetch boundary

**Status** Experimental, 28 December 2026. Applies to the SDK and the maintained Fetch adapter. The original feasibility lab is frozen.

Reuse the platform where it offers the same guarantee for the actual caller. Keep the framework's application contract intact. Test both a network listener and a service binding whenever delivery can change the result.

| Owner | Responsibilities |
| --- | --- |
| Hosting platform | TLS, wire protocol, framing, connections and delivery. A deployment can also provide compression, redirects, caching, static assets or traffic controls. |
| EdgeBridge | Translate the exposed Fetch request into HTTP features, bound memory, preserve ownership of I/O, propagate cancellation, and publish one validated reply. |
| ASP.NET Core and the application | Endpoint routing, request policies, host allowlist, authentication, DI, content negotiation, serialization, middleware and business logic. |

## Why the distinction matters

### Encoded bodies and lengths

The original Worker could compress a gzip response a second time under one `Content-Encoding` field. The adapter now sets the provider's `encodeBody` option to `manual` when an encoding survives translation. If Connection nominates a present Content-Encoding field, reject the contradictory response with an empty 500. Stripping the field alone would silently change the interpretation of the bytes. The application still chooses its representation and `Vary`. The unencoded path retains provider defaults.

The [wire regression](../../tests/http/response-wire.test.mjs) compares the bytes received over HTTP and through an untouched service-binding forward. It also reads the response inside the receiving Worker. In the pinned workerd, the read yields decoded content while the fields describe the encoded representation. Inspecting the final HTTP response alone can also hide an inconsistent length visible to a binding.

- The managed adapter accepts an absent length or one nonnegative decimal integer in Int64 range. It normalizes leading zeros, rejects malformed or multiple values and checks the actual byte count of ordinary bodies. HEAD and 304 can describe the selected representation. Remove the length on 204 and set a supplied length to zero on 205.
- The provider checks the canonical wire record before constructing a Fetch response. Keep this check even when HTTP egress calculates the length. The codec also handles records supplied independently of the managed server.
- Charge original header values against each side's own budget during copying, including fields that will be stripped. Preserve separate Set-Cookie values. Strip Connection, Keep-Alive and fields named by Connection. Unsupported upgrades, transfer codings and trailers in a managed response fail closed.

### Application policy

The SDK uses an empty ASP.NET Core builder. When the application supplies `AllowedHosts`, a startup filter installs Microsoft's host filtering before routing and the application's pipeline. It checks the exposed Host, falling back to the Fetch URL authority if the provider supplied no such field. It does not infer a trusted proxy, an external scheme or client identity. See [SDK configuration](../../sdk/README.md#application-policy-and-json).

The [host matching suite](../../experiments/upstream/README.md#host-matching) exposed a local workerd authority that JavaScript tries to parse as IPv4. When URL parsing fails, the adapter accepts a bounded dotted decimal name with at least two labels of 1 to 63 digits, no leading zeros on multi-digit labels, and an optional port of at most five digits in range. The exposed Host field must survive connection filtering and match the literal authority exactly. Without that corroboration the failed parse yields 400. This exception is for inbound routing only. The framework host allowlist still runs. No name is resolved and forwarded fields cannot supply the match.

Transport admission limits apply before the managed app starts. `IHttpMaxRequestBodySizeFeature` lets endpoint metadata set a second limit until the first read. A forward-only request stream makes that limit observable to model binding, BodyReader, raw reads and explicit rewind buffering. A rejected JSON bind skips the handler. A raw handler can already have executed code before attempting its first read. Setting the endpoint limit to null leaves transport admission intact. Tests exercise in-memory rewind only. File spill under browser-wasm remains outside the verified subset.

### Abort and completion

`HttpContext.Abort()` marks the request aborted independently of its replaceable token and cancels the original token. The managed import only flags the owner's mailbox. The owner cancels outstanding host I/O, rejects queued imports and drains managed work under the existing grace deadline. The [live origin test](../../tests/sdk/RetryProbe.cs) waits until a service starts pulling bytes, then checks cancellation and a fresh exchange.

| Event | Observable outcome |
| --- | --- |
| Application abort | Discard all pending application metadata and body. Fetch synthesizes an empty 499. Kestrel can reset a TCP connection. |
| Inbound disconnect | The owner cancels work. A disconnected peer may never observe the internal 499. |
| Deadline | Existing 504 and bounded cleanup. Retire a runtime that fails to drain. |
| Throwing completion callback | Finish the other callbacks and dispose the scope. A buffered reply can still become an empty 500. Kestrel may already have sent its successful response. |

### Reservations and committed bytes

A JSON producer can ask a PipeWriter for space for worst-case UTF-8 conversion. In the greeting fixture, the old 256 KiB reservation limit rejected 87,377 ASCII characters even though the body would fit. The SDK and maintained sample now allow one temporary reservation up to 768 KiB per writer. A direct `FetchServer` keeps the strict default unless `maxReservationBytes` is set. This is a finite allowance for the tested serializer shapes. Larger hints can still fail.

Advance checks the 256 KiB committed limit even on the temporary path. A failed reservation or overrun faults the response. Stream and BodyWriter share this budget. The initial implementation cached a cleared scratch array. [Aggregate admission](0010-response-admission.md) removes that spare and accounts for growth and transfer. A writer can hold up to 1 MiB across its body and scratch arrays. With 64 active owners those arrays alone could reach 64 MiB. Growth, snapshots, encoding, application data and Mono add to that. Measure memory on the target deployment before choosing an admission limit. See the [reservation tests](../../tests/http-server/ResponseBudgetTests.cs).

## Verification and next decisions

Run `bash eng/verify.sh` with the [repository prerequisites](../../README.md#run-all-development-checks). The [clean SDK consumer](../../tests/sdk/run.sh) compares the shared application assembly before trimming, then exercises Kestrel and workerd with and without Node compatibility. The [HTTP probes](../../tests/sdk/boundary.mjs) compare dynamic gzip, identity, q=0, precompressed assets, allowed and rejected hosts, problem responses, body limits, application aborts, completion failures and large JSON. These are local results. Hosted evidence in earlier decisions describes earlier builds.

Keep application middleware active. An opt-in delegation policy needs a verified entry path, method and route scope, matching behavior on failures, and explicit handling for callers that bypass public ingress. Cache keys and invalidation, rate-limit identity and consistency, protected assets and redirect authority need separate proofs. The [roadmap](../../ROADMAP.md#path-to-the-v05-preview) tracks that work and the scheduler and serialization experiments independently.
