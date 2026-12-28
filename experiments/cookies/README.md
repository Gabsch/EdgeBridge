# Cookie authentication with a host-backed encryptor

**Local experiment for #31 and #43. Never deploy this fixture.** It issues fixed synthetic identities without credentials, uses short-lived test material and exposes purpose checks. It is not a production authentication service. The [unchanged control](../state/README.md) still fails on the pinned browser-wasm AES implementation. Nothing in the SDK enables this experiment automatically.

## Boundary under test

The [same API](Probe.cs) uses AddAuthentication, AddCookie, ordinary claims, a role policy, SignInAsync, SignOutAsync and RequireAuthorization. ASP.NET Core still owns ticket serialization, the outer protected payload, application name, purpose chain, challenge, denial and expiry. The test compares the shared DLL before Worker trimming.

The two launchers install the same read-only test [IKeyManager](Ring.cs). Its key handles implement Microsoft's [IAuthenticatedEncryptor](https://learn.microsoft.com/aspnet/core/security/data-protection/extensibility/core-crypto?view=aspnetcore-10.0). Both retain the complete additional authenticated data supplied by the framework. The implementations use [AesGcm](NativeCipher.cs) on Kestrel and synchronous [node:crypto](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/) in [workerd](provider.mjs) through [JS interop](WorkerCipher.cs). No blocking waits on JavaScript promises are needed.

Both test adapters use the same fixture representation for the inner AEAD result with a fresh 12-byte random nonce, ciphertext and 16-byte tag. Worker key material stays in the test host. The managed Worker receives identifiers, operation inputs and results. The global import is private to the disposable test runtime, with one application and a single immutable configuration. **Both hosts opt in.** This does not read existing default ASP.NET Core key rings or promise compatibility with stock Kestrel cookies.

## Run

From a clean checkout with the [repository prerequisites](../../README.md), run

```bash
bash experiments/state/run.sh "$PWD"
bash experiments/cookies/run.sh "$PWD"
```

The driver generates disposable material after publishing. Each child starts on loopback. Native configuration uses a test process environment variable. Worker configuration uses a temporary workerd file in a restricted directory, removed after startup. The harness keeps tickets in memory, never logs their values and uses a new process for each configuration. It checks cookie attributes and resends test values explicitly. TLS termination and real browser storage policy are outside this run.

## Observations

Linux x64, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12, Worker compatibility date 2026-01-01 with new_module_registry, enable_request_signal and nodejs_compat. The publish reported IL2104 for System.Private.Xml. Recheck trimming on upgrade.

| Case | Expected and observed |
| --- | --- |
| Missing cookie, authorized reader, unauthorized role, authorized editor | 401, 200, 403, 200 |
| Kestrel to Worker and back, second Worker, replacement process | Accepted with matching keys and application |
| Two principals behind a barrier in each of three processes | Each kept its own identity |
| Identical purpose, different purpose, other application | 200, 401, 401 |
| Unrelated key ring, same key ID with other key material | 401, 401 |
| Short ticket after expiry | 401 on both hosts |
| Sign out | Expired deletion cookie. An independently retained ticket still works until expiry or key removal. |
| Provision new and old keys, then remove old | Both accepted during overlap. Only new tickets accepted after removal. |
| Five bad configurations | Native launcher refused startup. Worker returned 503 and issued no cookie. |

## Open work

This validates a synchronous framework extension point on local workerd with Node compatibility. No hosted provider, durable key store, automatic generation, live refresh, per-user revocation, key-use limits, real identity verification or plain workerd provider is qualified. A production design needs protected storage, explicit purpose and tenant separation, audit, rollover and revocation across isolates, an approved key lifecycle and a supported provider implementation. The fixture's relative activation dates simulate rollover only. An application must also establish CSRF defenses, transport and cookie policies. Keep #31, #43 and #45 open.
