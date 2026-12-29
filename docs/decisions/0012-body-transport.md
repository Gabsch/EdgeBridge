# 0012. Opt in to owned binary body transfer

**Decision, 29 December 2026.** Offer an eager binary transport alongside the existing Base64 envelope. Keep the HTTP behavior and startup defaults stable. This is a source trial for the pinned, single-threaded Mono runtime.

## Motivation

The [initial comparison](../../experiments/transport/README.md) found that a 240 KiB response spent significant time converting its body to and from 327,680 Base64 characters. A small response saved no consistent latency. The [SDK size sweep](../../experiments/size-sweep/README.md) and [protected application](../../experiments/documents/transport.md) test the packaged implementation. Their results describe local workerd processes. The measurements do not establish a universal crossover size.

## Negotiation

The [SDK](../../sdk/README.md#choose-the-body-transport) selects one requested mode per Worker. A caller cannot change the selection with HTTP fields. The default entry and the optional named HTTP handler use the same setting. An explicit createWorker option takes precedence. Version 1 starts without a capability probe.

The [provider](../../src/EdgeBridge.Cloudflare/http.mjs) can read input before shared startup. For a requested v2 transfer it retains a bounded owned array. During startup it checks for StartBinary, TakeBody and BodyTransportVersion. An exact numeric 2 selects v2. An absent export or a different version selects v1 and encodes even the already-buffered first request. A throwing probe fails startup. When using a custom entry point, observe the selected mode through onTransportSelected. The published manifest records intent only.

## Ownership

1. The dispatcher reserves an invocation ID before it consumes the Fetch body. The codec enforces the same length, headers and byte limits on both paths.
2. StartBinary receives the ID, version 2 metadata with an empty body field and a byte array. The managed host rejects inline data and adapts the request to the existing FetchServer contract. A zero-byte body is distinct from the absence of the binary argument.
3. The application and scheduler run unchanged. The managed response snapshot belongs to that invocation. Tick returns version 2 metadata with an empty body field. Only a matching reply allows the caller to take the snapshot by ID. The take consumes that slot exactly once.
4. The provider checks the returned array, HTTP status, header budget, length and suppression rules. It constructs the Fetch response before releasing the [transfer reservation](0010-response-admission.md). The release also removes any untaken slot after errors, aborts or retirement. A non-draining owner still retires the isolate.

Array marshalling and buffering involve copies. No view into Mono memory is retained across an await. No application request is replayed after dispatch. The existing Base64 projection stays in the reservation budget until there is independent evidence for a new policy.

## Scope of qualification

The [codec tests](../../tests/http/body-transport.test.mjs) cover missing exports, a mismatched version, a throwing probe, typed and empty bodies, malformed replies, single-use transfer and no retries. The [SDK suite](../../tests/sdk/run.sh) runs the HTTP boundary on Kestrel and both local Worker modes, verifies actual transport selection and exercises an explicit v1 override of the v2 publish setting. The protected document workflow adds two identities, real scopes, cancellation, restarts and aggregate pressure.

Deferred reads remain an [experiment](../../experiments/transport/README.md). Early exits can save work, while accepted bodies require additional interop and scheduling. There is no automatic threshold, streaming mode or change to unselected HttpClient calls.
