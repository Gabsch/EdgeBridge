# Reproduction and acceptance protocol

## 1. Establish the baseline

Record SDK, Microsoft runtime pack, ASP.NET shared framework, OS, V8, workerd, Node and compatibility date. The primary tests use 2026-01-01. The comparison projects separately use 2025-01-01. Use the pinned configuration first. Review any loader changes when updating one component.

1. In a scratch copy of `controls/wasm`, run `node build.mjs`. Its 44-byte WebAssembly module computes 7 × n + 11. Node checks five inputs. An initial private Worker deployment accepted this artifact. A control HTTP response would only demonstrate a WebAssembly import.
2. Run the Mono-only test from the top-level README. Expect a .NET description, browser-wasm RID, Wasm architecture and a managed assembly ID. The browser-wasm name describes the .NET build target. The test Worker calls the application Worker through a service binding.
3. Run the combined test from a clean directory, including the negative control. Check for both `route.status = 200` and `route.disposals = 1`. A successful Mono-only build will report `route = null`. It cannot satisfy the combined test's acceptance criteria. The burst script will also fail if the ASP.NET surface is unavailable.
4. To repeat the alternate paths, read the README in each of `controls/browser-poc` and `controls/aspnet-poc`. Run the scripts independently. Their Workers 0.2.0 dependency and local packaging adaptations are specific to those experiments.

## 2. Verify a private deployed build

Package the seven files in `runtime/dist/server/` using the Sites Worker contract and an owner-specific hosting manifest. Keep the compiled runtime adjacent to the ES modules. A successful upload is an intermediate result. If further releases are made, use the manifest and assembly ID for that release.

Open the private Site as its owner and use a unique test value. The root page renders on the server and has no application-side browser JavaScript. Avoid real identifiers in the query string. A browser may follow a sign-in redirect before any Worker code runs.

| Path | Expected response for the integrated build |
| --- | --- |
| `/sync?q=Sol62` | HTTP 200, .NET 10.0.16, browser-wasm, Wasm and `26LOS` |
| `/async?q=Sol62` | HTTP 200 and `726LOS` after the managed call crosses the JS boundary and resumes |
| `/api/probe/Sol62` | HTTP 200 and JSON with input, output and scope. Header X-Probe-Scope equals the body scope. X-Probe-Disposals is 1 |
| `/api/missing` | ASP.NET Core 404 and the disposal header. A random URL rejected before dispatch does not test this |
| `/verify?q=Sol62` | Combined JSON including the managed assembly ID, both results and the route result |
| `/?q=Sol62` | Server-rendered page with the same checks and a link to the JSON |
| `/verify?q=!` | HTTP 400 before dispatch |

Correlate the result with `EdgeBridge verified`, runtime version, the assembly ID and status 200 from Worker logs when available. That message is emitted after the integrated checks. Test a new value and retain a redacted response alongside its release. The diagnostic sequence counter can reset between isolates. Different clean builds can have different assembly IDs. A managed ID is a correlation aid rather than remote attestation.

**Failure classification**

- A sign-in page establishes only that access is gated. Keep the Site private.
- A missing module or MIME error before entry suggests investigation of the provider's module packaging.
- If the sync path works but the async path fails, investigate scheduling. A 128-iteration bound is a diagnostic safeguard. It cannot cancel an outstanding managed operation.
- If both Mono checks work but the ASP.NET route fails, inspect trimming, startup and HTTP feature support. Repeat with the separate Mono-only build when isolating a packaging issue.
- A platform CPU or memory error requires provider telemetry and a smaller reproduction. Distinguish startup at module import, first-request initialization, and warm execution.

## 3. Evidence and its limits

On 27 December 2026 the owner used `ChatGPT` on the hosted root page. Its displayed route status was 200. The managed module ID matched the local archive replay. Worker log queries returned no entries. A redacted transcription and a local consistency test preserve the observation without sharing the screenshot or private hostname.

Run `node evidence/check.mjs` at the repository root to compare the recorded observation with the publication record, local replay, manifest and negative control. The check runs offline. It cannot certify deployment or measure a live service.

| Evidence | Content |
| --- | --- |
| `publication.json` and `hosted-verification.json` | Redacted deployment metadata and the owner-observed result on the private Site |
| `mono-only.txt` and `mono-only.json` | Two configurations from a clean build without ASP.NET Core |
| `combined.txt` and `combined.json` | Clean combined build using the Microsoft loader with targeted adaptations |
| `site-build.txt` and `site-build.json` | Local tests of the exact build selected for private publication |
| `archive-replay.txt` | After extraction and matching all seven module hashes, the uploaded files passed the local default suite again |
| `archive-negative.txt` | A copy of the archived modules failed as expected after removal of only the managed application resource |
| `checks.txt` | The reusable integrity and negative-control scripts passed on the clean integrated build |
| `burst.txt` | Eight batches of 32 calls per configuration. Each call checks output, matching scope ID, one disposal and uniqueness |
| `site-burst.txt` | Same two local burst runs using the files from the build selected for Sites. The build hashes matched the release manifest |
| `early-failure.txt` | Earlier version without explicit scheduler assistance. A pending promise failed in a concurrent test |
| `controls/*/verified-run.txt` | Separate baseline packages. Only the alternate ASP.NET experiment exercises JSON POST |

Paths and long native stack lines in captured logs were normalized for sharing. No timings here are hosting benchmarks.

## 4. Decision gates after this snapshot

| Gate | Required observations before calling it complete |
| --- | --- |
| Hosted repetition | Met for two synthetic inputs. See [the two hosted runs](../evidence/qualification/README.md) and their separate same-build comparisons |
| Direct Cloudflare deployment | Met for private service bindings. [Direct results](../evidence/qualification/direct.json) record the flags, exact responses and module digests. Public ingress remains untested |
| Application portability | Same handlers, middleware and DTOs under Kestrel and the Worker. Compare exact bodies, headers, statuses, routing and service lifetime on a shared corpus |
| Async reliability | A real delayed HTTPS or platform binding operation. Overlap, cancellation and client disconnects. Prove no cross-request state and no unfinished continuations. Remove or justify internal scheduling hooks |
| Resource fit | Measure cold starts across fresh instances, warm p50/p95/p99, CPU, peak memory, response sizes and failure rates under a fixed workload. Capture provider, plan, limits and versions |
| Public preview | Reproducible build, dependency notices, compatibility declaration, upgrade test, supported version policy and explicit limitations |

For the first parity corpus include UTF-8 and repeated query values, route constraints, empty content, JSON validation, 404 and 405, HEAD, multiple cookies, a thrown exception before response start, cancellation and asynchronous service disposal. Compare response-start and completion callback ordering. Never claim support for missing features purely because the app booted.
