# Cookie continuity and isolate state (#31)

**Local finding, 28 December 2026.** The pinned Worker build cannot issue or read this ASP.NET Core authentication cookie. The framework's ephemeral Data Protection provider raises `PlatformNotSupportedException` for AES. A request without a cookie reaches the same failure when the cookie authentication handler initializes. Keep cookie-dependent endpoints unavailable on this build. Do not treat an unavailable provider as a successful sign-in or silently use an unprotected ticket.

A separate [opt-in experiment](../cookies/README.md) tests framework cookies with a host-backed encryptor on both launchers. It leaves this default-provider control unchanged.

## Reproduce

From the repository root with the [pinned tools](../../README.md#run-all-development-checks), run

```bash
bash experiments/state/run.sh "$PWD"
```

The script packs the SDK, restores a new consumer from a temporary feed, compares the pre-trim shared application DLL and launches independent processes on loopback. The fixture has a synthetic sign-in endpoint for one fixed principal. Never deploy this fixture. It creates a new test certificate and private key in a restricted temporary directory after publishing the Worker bundle. The certificate file is a disposable local test credential, unsuitable for deployment. No keys go into the Worker. The harness keeps cookie headers in memory, checks their attributes and manually sends the cookie over loopback. Browser cookie policy and TLS are outside this test. The script removes the directories on exit.

## Results

The [saved run](local.jsonl) used Linux x86-64, .NET SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17 and V8 16.0.141.12. The trimmed Worker publish reported IL2104 for System.Private.Xml. Recheck both the warning and provider behavior after an upgrade.

| Observation | Kestrel | Both local workerd modes |
| --- | --- | --- |
| Framework Data Protection round trip | 200 | 503, AES unavailable |
| Anonymous request to protected route | 401 | 503, no cookie |
| Issue cookie | 200, one Secure, HttpOnly, SameSite=Strict cookie | 503, no cookie |
| Kestrel cookie on warm instance | 200 | 503 |
| Kestrel cookie on another fresh process | 200 with shared protected ring and matching identity | 503 |
| Kestrel cookie after restart | 200 with the same ring and identity | 503 |
| Different ring or different application name | 401 for each independent control | No shared provider qualified |

The [Kestrel launcher](Kestrel.cs) uses a certificate-encrypted filesystem ring. Missing certificate, absent ring directory and blank application name each stop this launcher before listening. The test checks protected XML storage, exchanges cookies in both directions between two running processes and verifies the original cookie on a fresh process. Each negative control also issues and accepts its own cookie. A shared key ring requires a trusted store, access to the appropriate decryption credentials, matching application identity and compatible authentication settings.

The [Worker launcher](Worker.cs) explicitly selects the framework's ephemeral provider and the same application name. The [fixture](Probe.cs) first reproduced HTTP 500 with unhandled cookie initialization. Its current test-only middleware maps the specific unsupported AES exception to 503 and clears any pending response headers. This mapping is an application decision. EdgeBridge does not install it. A generic 500, missing response, accepted principal or a Set-Cookie header on failure fails the check. A public endpoint independently calls the provider outside the authentication middleware. Both workerd configurations test two concurrent isolates and a replacement, beginning each with the real synthetic Kestrel cookie and checking the same input again when warm. Public probes remain functional afterward. Worker-to-Worker cookie continuity cannot be claimed when issuance itself is unavailable. No hosted deployment or hosted key storage was tested.

## State boundaries

- One singleton, IMemoryCache and the in-memory implementation of IDistributedCache each increment within a host and start over on an independent process or restart. The interface alone provides no shared storage. Cross-instance session needs a shared backing store and a compatible protected session cookie. The experiment exercises cache operations only.
- A one-permit fixed-window limiter returns 200 then 429 on each process. A peer can consume its own permit immediately. A global quota needs coordinated enforcement outside these local counters.
- The hosted service starts once per tested host. Graceful Kestrel termination calls StopAsync once. Other instances are forcibly terminated. Worker shutdown callbacks, completion of detached tasks and timer delivery after eviction are outside the contract. Keep essential work within the invocation or use a durable execution facility.
