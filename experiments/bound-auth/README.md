# A private ASP.NET Core cookie authority for a Worker application

**Decision for [#43](https://github.com/Gabsch/EdgeBridge/issues/43).** This is a local alternative for deployments that can run a trusted native service. It lets plain workerd enforce ASP.NET Core authorization without any cookie encryption keys or Node compatibility in the application. Retain the original failing control. No implicit fallback, provider registration or live sign-in has been added to the SDK. Never deploy this synthetic issuer.

## Compare the three choices

| Approach | Where the ticket is handled | What the local evidence permits |
| --- | --- | --- |
| [Default control](../state/README.md) | Framework Data Protection on Mono | AES initialization fails on the pinned browser-wasm runtime even for an anonymous challenge. The test maps the unsupported case to 503. |
| [Opt-in test encryptor](../cookies/README.md) | AddCookie in the application, using matching test providers on both launchers | Bidirectional cookies with Node compatibility and provisioned test keys. No per-request network call. Cookie deletion leaves a copied ticket valid. No support for default key rings. |
| [Native authority](../authority/README.md) | Microsoft's AddCookie, certificate-protected Data Protection ring and protected ITicketStore on Kestrel | Both Worker modes and a separate Kestrel consumer use the same ASP.NET Core application. Verify once per presented canonical ticket. Logout calls the authority again to delete the session. A saved copy no longer works on the next request. |

Each uses a distinct test configuration. The authority owns its own cookie scheme, keys, application name and ticket store. It cannot consume an arbitrary existing site's cookies. The application uses a standard AuthenticationHandler and RequireAuthorization. It has no local IDataProtector for antiforgery, session or other unrelated APIs.

## Boundary and failure handling

1. A local test driver alone holds an issuance credential and receives a synthetic cookie value from the [authority](../authority/Authority.cs). The harness sends the value manually as a single __Host-Authority cookie. There is no public sign-in endpoint, real account, browser or TLS in this test.
2. The [same application](Probe.cs) first rejects malformed and duplicate credentials. No caller-supplied identity headers choose a user, authority, bearer or tenant. A named HttpClient posts the bounded ticket to a fixed verifier. The native launcher disables redirects, proxies and automatic cookies. The Worker has one HTTP_ORIGIN binding. Its [gateway](gateway.mjs) accepts only verification and logout and injects its own verifier credential. Ambient fetch is blocked in the harness.
3. The authority validates the protected session and its issuer and audience. On the trusted response path the client checks those identifiers and maps just three test subjects into claims. ASP.NET Core application policy decides access. Missing or rejected tickets get 401. A valid reader requesting the editor route gets 403. Service rejection, a wrong audience on a successful response, an unrecognized principal, a redirect or an unavailable authority returns 503. Protected responses use no-store.
4. Sign-out first requires an authenticated request and the test driver's explicit action header. The authority deletes the session before the client expires the cookie. Previously authorized in-flight actions are outside that guarantee. For maintenance, the authority must drain and stop before key rotation or revocation. Test both the overlap and final rejection of a real old ticket after a coordinated restart.

## Reproduce

From the repository root on Linux x64 with the [repository prerequisites](../../README.md#run-all-development-checks) installed, run

```bash
bash experiments/bound-auth/run.sh
```

The [driver](verify.mjs) checks the API assembly byte for byte before trimming, starts two authority processes serving one local directory and checks clients on Kestrel, workerd, and workerd with Node compatibility. Independent [authority tests](../authority/AuthorityTests.mjs) also inspect protected storage, simulate its loss and check the credential split. Credentials are generated after the build. Only loopback listeners and disposable files are used. The pinned Worker build still emits the System.Private.Xml IL2104 trimming warning.

## Deployment limits

An authenticated confidential channel to the intended service, isolated credentials, real identity verification, secure browser cookies, CSRF defenses, access controls on the repository and protected key custody are prerequisites. An identity header alone proves nothing. Every service that can verify a ticket receives a sensitive bearer value and must prevent logging, caching and forwarding it. Production use would also require deletion and retention policies, rate and capacity controls, an availability plan during key changes, audit and target-specific evidence. No live Workers or Sites binding, production key lifecycle or cloud pricing was tested.

## Local timing and results

[One completed run](local.jsonl) used Linux x64, .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12. All three consumers accepted the same reader and editor sessions, kept concurrent identities separate and agreed on challenge, permission denial, expiry and logout. The test rejected duplicates, false identity headers, a different application, wrong credentials and a valid response for a different audience. A deliberately broken verifier sent wrong and missing issuers, an unknown principal, a redirect and an unexpected Set-Cookie header. The native and plain Worker consumers both returned 503 without following the redirect.

| Consumer | Process to listen | First authenticated response after listen | Median warm | p95 warm |
| --- | ---: | ---: | ---: | ---: |
| Kestrel | 393 ms | 274 ms | 7.94 ms | 23.81 ms |
| workerd | 183 ms | 4,372 ms | 63.90 ms | 199.78 ms |
| workerd with Node compatibility | 374 ms | 4,047 ms | 38.29 ms | 55.48 ms |

The authority was already running. Each row has 24 serial warm requests on new loopback connections. The first request includes consumer initialization. Machines and builds shared resources, order was fixed, and the fixture checks each result. The sample describes end-to-end costs here. It cannot isolate verification overhead or predict provider latency. Each ticket-bearing request incurs a network hop and an uncached session lookup. A logout incurs two calls in total. The driver enforces correctness without a latency threshold.
