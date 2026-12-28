# Check a deployment profile before packaging

The Worker launcher can check declared hosting guarantees during publish. It
compares an operator's requirements with recorded probe results. It does not
contact the provider, authenticate evidence, discover routes, change the
generated Worker or disable ASP.NET Core middleware. Keep the application
policy in place until the configuration and the evidence have been reviewed.

## Try it locally

Copy the [synthetic profile](../tests/providers/mixed.json) beside the Worker
project as `edgebridge.capabilities.json`. From that directory run

```bash
dotnet publish -c Release -p:PublishProfile=Cloudflare -p:EdgeBridgeCheckCapabilities=true
```

With the example profile, the SDK reports compression verified for the public
request. The binding on the same path has no matching compression evidence,
no configured HTTP client binding and no support for the default Data
Protection provider. Each binding requirement has mode `inspect`, so the SDK
warns and continues. Change the binding's compression mode to `require` to
stop Worker packaging. Omitting the opt-in skips the check.

The JSON report is `edgebridge.capabilities.report.json` in the launcher's
intermediate directory under `obj/`, outside the Worker bundle. Route and
evidence numbers are one-based indexes into the input arrays. A null evidence
index means no matching result. The SDK reports fixed feature names and
diagnostics and omits operator IDs, paths and raw probe payloads. Treat the
report as evidence for that invocation only. A failed publish may leave an older
bundle in place. Never deploy from a failed build.

| Diagnostic | Action |
| --- | --- |
| EB007 | Correct the missing, malformed or conflicting declaration. |
| EB008 | Resolve the optional capability warning before relying on it. |
| EB009 | Satisfy the required guarantee. Worker packaging stopped. |

## Describe a deployment

Schema 1 uses the exact fields in the [example](../tests/providers/mixed.json).
Use non-secret identifiers consisting of 1 to 64 ASCII letters, digits, dots,
underscores and hyphens, starting with a letter or digit. Keep the UTF-8 JSON
file within 256 KiB. Never include credentials, cookies, account details,
production payloads or private URLs.

1. Give each deployment its own ID. Set `revision` to the version of the
   tested code and host configuration together. Change it whenever a binding,
   flag, compatibility date, route, application or provider policy changes.
   The SDK cannot detect account changes.
2. Enumerate every entry path explicitly. Use a distinct `ingress` ID for
   each public listener, private gateway or service binding. Use an uppercase
   HTTP method and an exact literal ASCII path, for example `/catalog`.
   No wildcard, template, query or prefix matching is performed. Unlisted
   routes have no guarantee. Paths with different behavior need separate
   tests. Keep multiple capabilities together in one route's `requests`.
3. Give each request a `feature`, a versioned `policy` ID identifying the
   exact expected behavior, a `configured` boolean describing deployment
   wiring and a `mode` of `inspect` or `require`. Include a feature only once
   per route.
4. Start with `evidence: []`. Compare the target ingress with the application
   baseline, including the negative controls below. Retain the redacted
   results separately under a `run` ID. For each tested capability submit
   a single matching row with that ID, the exact deployment, revision,
   runtime, ingress, method, path, feature and policy. List successful
   controls in `passed`. Use `result` of `unsupported` for known mismatches.
   Incomplete or stale evidence cannot satisfy a requirement. Never copy a
   public HTTP result to a service binding or a local test to a hosted target.

| Feature | Behavior to compare for the selected policy |
| --- | --- |
| `hostFilter` | Allow approved authorities and reject foreign ones. Compare missing Host behavior and URL fallback. |
| `httpsRedirect` | Verify scheme, redirect authority, preservation of methods and absence of loops. |
| `forwarding` | Bind trust to the configured hop, strip spoofed client values and verify original scheme and host. |
| `compression` | Exercise negotiation, identity, q=0 and Vary. Decode once and compare bytes. |
| `outputCache` | Compare variation, authorization isolation, invalidation and stale responses on errors. |
| `privateAssets` | Exercise authorized, anonymous and alternate entry paths. Verify cache isolation. |
| `rateLimit` | Compare identity, scope, atomic concurrent updates, windows, rejection and failure policy. |
| `httpOrigin` | Confirm a real binding, authority checks, caller ownership, overlap, cancellation and recovery. The launcher must enable `EdgeBridgeHttpClient`. |
| `dataProtection` | Verify purpose separation, application isolation, protected keys, rotation, restart and rejection. Reserve `aspnet-default` for the [unsupported built-in Worker configuration](../experiments/state/README.md). |

The [control names](../src/EdgeBridge.Sdk/capabilities.mjs) form a closed
vocabulary. `verified` means every required control is declared passed for a
configured policy in this exact scope. `unknown` covers missing or incomplete
observations. `needs-configuration` indicates a wiring gap. `unsupported`
records a negative observation or the pinned runtime limitation.
A capability report cannot prove that a new provider is safe or that any
particular application has registered it.

## Reproduce

From the repository root with the pinned SDK and workerd installed, run

```bash
node --test tests/providers/*.test.mjs
bash tests/providers/run.sh "$PWD"
```

The packaged-consumer test checks the report, runs the unchanged greeting
with both local compatibility settings, rejects missing required guarantees
and verifies that malformed JSON leaves no stale report. The synthetic rows
exercise the validator only. See the [hosting boundary](../docs/decisions/0006-hosting-boundary.md)
for independent tests of actual provider behavior.
