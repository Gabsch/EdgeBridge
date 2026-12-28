# Native cookie authority for #43 and #45

**Synthetic loopback experiment. Never deploy this service.** The fixture issues synthetic identities on demand to a privileged test driver. It contains no real sign-in flow. The [Worker integration](../bound-auth/README.md) calls the verifier with a separate credential.

This option keeps Microsoft's ASP.NET Core cookie handler and Data Protection implementation on Kestrel. Worker processes delegate authentication asynchronously and enforce their own application authorization policies. The [default Worker control](../state/README.md) still lacks AES support. The [opt-in local cipher](../cookies/README.md) takes a different approach and its tickets are incompatible with this one.

## Run on Linux

Use the repository's pinned .NET 10 SDK and Node. From the repository root run

```bash
dotnet build experiments/authority -c Release
node experiments/authority/AuthorityTests.mjs
```

The driver accepts an optional path to the Release Authority.dll. It creates private temporary storage, generates independent credentials after compilation and starts Kestrel on loopback. It logs only outcomes and timing, then terminates the child processes and removes the temporary directory. No deployment, account or pre-existing keys are needed.

## Protocol

All routes use POST with exactly one service authorization header. A consumer must pin the authority and expected application, disable redirects and ambient cookies, and fail closed on missing configuration, transport failures, service denial and unexpected responses. The private calls use plain HTTP exclusively on the test machine. A deployed equivalent would need authenticated, confidential transport, a trusted origin, isolated service credentials and verified identity provenance.

| Route | Bearer credential | Input | Success |
| --- | --- | --- | --- |
| `/issue/{kind}` | `AUTH_ISSUER_CLIENT`, test driver only | Fixed reader, editor or short path segment | 200 with only the cookie value as plain text |
| `/verify` | `AUTH_CLIENT`, gateway | Cookie value in the UTF-8 body | 200 with the fixed name, `X-Verified-Issuer` and `X-Verified-Audience` |
| `/logout` | `AUTH_CLIENT`, gateway | Cookie value in the UTF-8 body | 200 with an empty body after SignOutAsync |

Credential selection comes from the routed endpoint. The authority refuses equal credentials at startup. A verifier cannot mint a ticket. The issuer cannot verify or destroy sessions. All ambient Cookie headers are rejected. The maximum request body is 4,096 bytes. The authority returns 403 for rejected service credentials, 401 for a missing or rejected user ticket and 503 for unavailable session storage. The consumer must distinguish service rejection from an ASP.NET Core authorization denial. Only a successful verification returns trusted identity headers.

The application name scopes the framework key ring through SetApplicationName and appears in the authenticated audience claim. The issuer is fixed to `EdgeBridge.Loopback`. Both claims are checked by the authority. The caller must independently verify the response headers on the trusted channel. These point-to-point response headers have no standalone value as a portable identity assertion.

## Storage and operations

[Authority.cs](Authority.cs) takes a single command through `dotnet Authority.dll`. The [test driver](AuthorityTests.mjs) demonstrates the full lifecycle.

1. Supply a new absolute Linux directory with mode 0700 in `AUTH_ROOT`. Set `AUTH_CERT_PASSWORD` to an independent generated secret of at least 32 characters. Use a fixed `AUTH_APP` of 1–64 ASCII letters, digits, periods, underscores or hyphens. The default is `EdgeBridge`.
2. Run `prepare` once. It requires an empty directory and provisions a password-protected one-hour test certificate and a certificate-encrypted XML key in the local Data Protection repository. This experiment disables automatic key generation and requires an active key for issuance.
3. Set `AUTH_CLIENT` and `AUTH_ISSUER_CLIENT` to separate random credentials. The tests use 32 random bytes encoded in hexadecimal for each secret. Run `serve` for each peer. Each prints its ephemeral loopback port. Invalid startup configuration returns exit 78. Give the gateway only its own verifier credential.
4. To change service credentials, restart the affected authorities and replace the associated clients. Each running authority accepts exactly one value per role. Coordinate changes to avoid an outage or continued access through stale peers.
5. Stop every authority sharing the repository before running `rotate`. Start the peers again to read the new active key and keep prior tickets valid. After overlap, stop all peers, run `revoke-old` and restart. This persists revocation of every earlier non-revoked key, leaving the XML files intact. Existing sessions protected by those keys become unusable.

[Microsoft's key management documentation](https://learn.microsoft.com/aspnet/core/security/data-protection/implementation/key-management?view=aspnetcore-10.0) describes independent process caches. A shared Linux file lock held during serving blocks either maintenance command. The experiment deliberately takes downtime and assumes cooperating processes on a single local filesystem. It does not qualify network filesystem locking, external key-ring mutations, continuous rotation or recovery from a crash midway through maintenance.

The framework protects an opaque session handle in the cookie. The ITicketStore uses TicketSerializer and a separate Data Protection purpose scoped to each handle for immutable records. Issuance creates a fresh file exclusively before returning the handle. Verification reads the record on every request. Logout removes it. A saved cookie fails on subsequent requests across peers and restarts. A verification already in flight can complete using a previously read ticket. Sliding renewal is disabled. Tickets expire after ten minutes, or five seconds for the short fixture. Abandoned files persist until cleanup of the disposable directory. This store has no quotas, periodic cleanup, multi-host failover or power-loss durability guarantee.

The filesystem and process environment must remain private to the test harness. Encryption alone cannot authorize repository writes. The certificate file lives alongside the encrypted ring in this synthetic experiment. A real deployment needs an independently managed protected key service, access controls and audit, a separate user authentication flow, secure browser cookie transport and CSRF controls.

## Local observations

On Linux x64 and ASP.NET Core 10.0.16 the driver verified two serving peers, application isolation, service credential separation and replacement, rejection of ambient cookies, protected XML and session persistence, expiration, logout across live peers and restart, a missing session store with recovery, key overlap and revocation. Both replacement peers denied the old ticket and accepted the current ticket.

One local run measured 440.928 ms from process launch to the listening port, 180.099 ms for the first issue and 3.296 ms median / 49.696 ms p95 over 32 sequential warm verifications after one verification warmup. These times include Node and loopback transport on a shared build machine. The launch excludes provisioning. Each verification incurs one authority call and a protected session read. Worker scheduling, external network cost and production latency are outside this measurement. No timing threshold is enforced.
