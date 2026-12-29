# Body transport in the protected document workflow

The [direct transfer experiment](../transport/README.md) measured isolated endpoints. This [#25](https://github.com/Gabsch/EdgeBridge/issues/25) comparison adds the application's ticket verification, authorization, shared storage, asynchronous HTTP calls and cleanup. All requests use synthetic local records.

## Reproduce

From the repository root with the [pinned Linux toolchain](../../README.md#run-all-development-checks) installed, run

```bash
DOCUMENT_TRANSPORT_COMPARE=1 bash experiments/documents/run.sh
DOCUMENT_TRANSPORT_COMPARE=1 DOCUMENT_PRESSURE=1 bash experiments/documents/run.sh
```

Each command builds one SDK consumer and publishes it once. The second command adds the existing [pressure fixture](pressure.md). The [comparison driver](compare.mjs) launches the complete verifier first with the default transport, then with `bodyTransport: 'binary-v2'`. The two verifier processes create independent throwaway credentials and storage. Both check the published module hashes against the manifest and require identical SDK and application digests within that comparison.

A loopback entry imports the published HTTP launcher and counts `onTransportSelected` callbacks. The verifier requires exactly one reported selection per Worker process and compares its value to the expected protocol. Falling back to Base64 on a binary run fails the comparison. The entry also counts application requests and checks the total against ASP.NET Core scope creation. The diagnostic call that reads these counters bypasses the application and is excluded. No transport option is applied to Kestrel.

The first run uses the [ordinary workflow](README.md#what-runs), including the cross-host write race, failure under outage, restart, stale writes and revocation. Each workerd mode must demonstrate selection on the initial listener and a fresh replacement. The second run requires the pressure assertions, including authenticated cancellation and Unicode document reads with fifteen simultaneous holders. After releasing all holders and before the diagnostic collection, it measures 24 additional transfers alternating between accounts. Each authenticates, checks every byte of a 64 KiB upload and returns a checked 256 KiB body. This synthetic pressure endpoint tests transport limits. The document API keeps its 1,024-byte application limit.

## Local evidence

[Recorded comparison](transport.jsonl), Linux x64, SDK 10.0.405, ASP.NET Core and Mono 10.0.16, Node 24.24.0, workerd 2026-12-17, V8 16.0.141.12. The existing System.Private.Xml IL2104 warning remains. Each command records its own digests. Separate builds can have different hashes.

Each cell reports the median and nearest-rank p95 for 24 serial warm calls in milliseconds. Wall time includes a fresh loopback connection, authentication, application work and the full response. The process also performs untimed checks. The fixed order and concurrent workloads on a shared machine limit latency comparisons.

| Operation | Listener | Default median / p95 | Binary median / p95 |
| --- | --- | ---: | ---: |
| Analysis | workerd | 118.89 / 338.10 | 133.56 / 314.37 |
| Analysis | workerd with Node compatibility | 148.54 / 789.42 | 106.77 / 143.60 |
| Large transfer | workerd | 78.55 / 379.85 | 58.00 / 98.99 |
| Large transfer | workerd with Node compatibility | 88.18 / 153.21 | 48.42 / 107.07 |

Both transports passed in both Worker modes. The application returned one successful update and one version conflict in every write race. State survived restarts, stale updates and deletes failed, and revoked tickets received 401. Each of the four pressure runs recorded eight expected empty 503 responses, the expected 200, 500, 200 sequence at the text limit, and zero live or abandoned reservations after recovery.

The [results](transport.jsonl) cover 12 confirmed Worker starts and 872 managed Worker requests. Each ordinary listener served 87 requests and its replacement 17. Each pressure listener served 114. `disposedAtCheckpoint` counts prior disposals at the diagnostic call, which is itself still active. The ordinary workflow samples this before the write race at request 82. The pressure workflow samples it at request 114 after the additional timed calls and drain check. These counts exclude Kestrel, the gateway and the separate verification and storage services.

In these samples direct transfer had a lower median on both large-body paths. The authorization and analysis path has small messages and also includes multiple service calls. The default Node-compatible analysis p95 reached 789 ms. With only 24 samples that percentile is the second slowest request. Treat the results as local checks for compatibility and potential savings. Independent Workers and private Sites still need separate qualification.
