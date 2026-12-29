# Protected document workflow

[Issue #46](https://github.com/Gabsch/EdgeBridge/issues/46) asks whether a single application can protect, upload, read, analyze and delete synthetic documents across independent hosts. The [first consumer case study](case-study.md) motivated this test. Only this public fixture tests durable state and authorization. It contains no consumer sources, records or credentials.

## Reproduce

From the repository root with the [pinned Linux toolchain](../../README.md#run-all-development-checks) installed, run

```bash
bash experiments/documents/run.sh
```

The [runner](run.sh) packs an isolated local feed, creates an SDK consumer and compares the two Release API DLLs byte for byte **before trimming**. The Worker publish still emits IL2104 for System.Private.Xml. The [driver](verify.mjs) generates credentials after the builds and removes its private temporary directory on exit. The two launchers use one [ASP.NET Core application](Documents.cs). None of the test issuers, loopback credentials or diagnostic endpoints should be deployed.

An optional [combined pressure run](pressure.md) overlaps protected document operations, 64 KiB synthetic uploads, 256 KiB replies and upstream cancellation. It reproduces a six-byte writer hint that caused 1,019-byte document reads to fail under load and checks recovery on both local Worker modes.

An optional [transport comparison](transport.md) runs each workflow against the default envelope and the opt-in binary body transport with a single SDK publish. It checks which transport each Worker actually selected, including replacements after restart.

## What runs

1. A separate native [ticket authority](../authority/README.md) issues synthetic cookies to the driver. Its certificate-protected key ring and protected ticket store persist across process restarts. The [existing handler](../bound-auth/Probe.cs) authenticates tickets through a named client. ASP.NET Core enforces access. The reader and editor own separate documents, each under the same two allowed names. The editor alone can use the separate edit-policy route. A third, short-lived ticket has no document permission.
2. Either owner can create, read, replace, analyze and delete their own document. The application derives the key from the verified subject. Text uses strict UTF-8. Upload accepts text/plain or a length-delimited multipart envelope with exactly one text file named `document`. The app limits the complete form to 2,048 bytes and content to 1,024 bytes. It ignores filenames. [#32 checks](../hosting/README.md#verify-decompression-multipart-binding-and-rewind) separately cover the larger transport ceiling, spills and rewind.
3. [Kestrel](Kestrel.cs) targets fixed loopback listeners. The [Worker launcher](Worker.cs) uses two named clients with one bound origin. The [gateway](backend.mjs) separates credentials, filters routes and dispatches to the verifier, [SQLite-backed Durable Object](../shared-state/README.md) and a bounded test analyzer. The analyzer sees the original document over HTTP. It checks decoded text against the expected synthetic text and returns a fixed review instruction. This measures transport and application behavior, with no inference service.
4. Conditional updates and deletes require one canonical, strong numeric If-Match tag. Missing preconditions return 428, malformed tags 400, and the fixture reports version conflicts as 409. Creation is conditional on absence. Each successful write has a new revision and a one-hour test lifetime. Two independent Workers racing the same revision must produce one success and one conflict. A delete followed by recreation must invalidate the previous tag.
5. The analyzer delays either headers or the rest of a partially delivered body. A linked 1,200 ms cancellation deadline fires while the other account completes its own analysis. The driver requires a 499 test outcome, an observed socket abort at the right phase, the correct sibling document and a successful recovery. The diagnostic endpoint counts each prior scope disposal and one fixed ILogger event per request. Its own scope stays active until its response finishes.
6. Stop storage while the verifier remains available. Check reads and writes fail closed with 503. Stop every app and the verifier too. Reopen the two private storage directories, issue no new owner tickets, verify the winning bytes on all launchers and repeat the authorization checks. Revoke a retained ticket at the authority and require 401 everywhere.

## Compatibility and resources

[Recorded run](local.jsonl) on Linux x64, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. The API DLL was 140,800 bytes. The 15 Worker modules totaled 12,473,230 bytes, or 4,730,005 summing individual gzip sizes. This excludes separate services and says nothing about plan eligibility or resident memory.

| Route | Qualification | First analysis | Warm median | Warm p95 |
| --- | --- | ---: | ---: | ---: |
| Kestrel | Verified locally | 295 ms | 25 ms | 118 ms |
| workerd | Verified locally | 3,504 ms | 92 ms | 118 ms |
| workerd with Node compatibility | Verified locally | 3,648 ms | 82 ms | 89 ms |
| Independent Cloudflare Worker | Needs protected deployment and binding evidence under [#1](https://github.com/Gabsch/EdgeBridge/issues/1) | Unknown | Unknown | Unknown |
| Private Sites | Separate in-memory consumer only. Native verifier and shared storage route unqualified | Unknown | Unknown | Unknown |

Each listener starts fresh against the same running services and pre-seeded state. Node measures a new loopback connection through the complete response. Process start through listen is separate. The first Worker call includes lazy initialization. Warm statistics use the next 24 sequential calls per launcher, with nearest-rank p95. The managed timer covers scoped operation construction to OnStarting, including nested waits. Analyzer time covers reading its input through closing the response. These intervals overlap. Do not add them, infer CPU, compare individual percentiles as paired differences or set performance thresholds from one run. [Deployed Worker clocks](https://developers.cloudflare.com/workers/runtime-apis/performance/) can stay fixed between I/O operations.

**Requires configuration.** A real installation needs protected transport, authenticated bindings, key custody, provisioning, browser antiforgery protection, resource budgets and a retention policy. The temporary server-side cookie helper is a deliberate dependency. The unsupported default browser-wasm Data Protection provider remains [a separate control](../state/README.md). The app only logs counts and statuses through a dedicated sink. It does not expose a production logging, identity or upload service. Request cancellation here tests an application deadline. Client disconnects and hostile transport conditions have separate coverage.

Microsoft's [upstream compatibility suite](../upstream/README.md) covers routing and authorization. This workflow reuses the SDK template, verifier and storage experiments to add the cross-account and restart assertions specific to this application. No upstream conformance claim follows from these results.
