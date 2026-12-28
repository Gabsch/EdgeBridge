# Inspect an ASP.NET Core consumer before deployment

[Issue #34](https://github.com/Gabsch/EdgeBridge/issues/34) asks what an existing application uses and where the selected Worker route has evidence. This opt-in development tool reads already compiled .NET images, an optional English build log and an optional [SDK route profile](../../sdk/capabilities.md). It never loads an application assembly into the CLR, runs the application, imports the target's JavaScript or changes the publish. No scanner code ships in a Worker.

## Publish with the SDK

Pass `-p:EdgeBridgeCompatibilityReport=true` to a Cloudflare publish with the
[locally built SDK](../../sdk/README.md#inspect-the-published-worker).
The SDK includes the inspector and runs the equivalent of `--bundle` on the
completed publish. It prints the intermediate report path. Diagnostic logs and
route evidence are separate inputs to the CLI below.

## Try it

From the repository root with .NET SDK 10.0.405 and Node 24.24.0, build the inspector and a deliberately mixed application. Only use trusted build outputs. The metadata reader is a development tool for your own builds.

```bash
dotnet build tools/compatibility -c Release
dotnet build tests/compatibility-report/fixture -c Release
fixture=tests/compatibility-report/fixture/bin/Release/net10.0/Fixture.dll
node tools/compatibility/report.mjs --dll "$fixture"
node tools/compatibility/report.mjs --dll "$fixture" --symbols --root Fixture.RevisionStamp::Create
node tools/compatibility/report.mjs --dll "$fixture" --symbols --root Fixture.RevisionStamp::WithMetadata
```

The first selected method serializes an anonymous revision input with the default options. The second explicitly supplies the generated type information for a named input. The first call should produce one `anonymous-default` finding and the second zero. These controls test detection. They do not prove that the two contracts produce equivalent revisions in a real app.

For a native build, use `--dll` once per application assembly, including the executable DLL and the application libraries to traverse. Supply up to 64 distinct DLLs, 64 MiB total. For a trimmed Worker, pass the directory containing the SDK's manifest and server modules. For example, from a checkout with the published consumer in `$bundle`, run

```bash
node tools/compatibility/report.mjs --bundle "$bundle" --build-log "$log" > report.json
node tools/compatibility/report.mjs --bundle "$bundle" --symbols
```

Use a fresh destination outside the publish directory. A failed build that produced no managed artifact can still be inspected with `--build-log "$log"` alone. The scanner never invokes MSBuild on the supplied project. Exit 0 means the tool generated JSON, including when it found issues. Invalid input, a stale profile, a missing inspector or a failed scan exits 1 with a fixed message. Inspect `diagnostics.errors`, `capabilities.blocked` and the findings independently. A green report cannot make a failed publish deployable.

### How to read schema 1

| Field | How to use it |
| --- | --- |
| `artifact` | Worker SDK and Mono pin, trimming, JSON reflection switch, packaged transport and SHA-256 of exact manifest bytes. For DLLs only, the identifier hashes the sorted list of lowercase file SHA-256 digests joined by one newline between entries. Runtime configuration is unknown for DLLs. |
| `diagnostics` | Counts, codes and next actions for recognized EB001 through EB011, IL, WASM, NETSDK and SYSLIB103x records. Exact duplicate console lines count once. IL1xxx and IL2xxx contribute to trim counts. Supply up to 8 MiB of UTF-8 output from the corresponding build. The tool cannot authenticate a log or establish that a log is complete. |
| `analysis.features` | Possible and unlinked call sites for HTTP, JSON, authentication, session and cache, configuration, hosted services and form uploads. One JSON client call also contributes to HTTP usage. Absence of a pattern proves neither compatibility nor absence of the feature. |
| `analysis.findings` | One-based image index, MethodDef token, IL byte offset, framework category, reachability and optional JSON details. Numeric locations refer only to this build. DLL order follows the command. Selected Worker modules follow manifest assembly order. |
| `analysis.json` | Counts for possible call paths and the actions for each rule. Review unlinked findings separately in `analysis.findings`. |
| `capabilities` | Operator-supplied route controls evaluated by the same SDK policy as publish. The route and evidence indexes point into the private input arrays. An omitted log or profile has `supplied: false`. |

Default output omits application names, paths, credentials, literal strings, source code, diagnostic messages, route names and operational identifiers. **Keep `--symbols` output private.** It adds application type and method names plus one possible chain from a root per linked site. A name can itself be sensitive. Review any report before sharing. Neither mode emits user data from the application.

### Match evidence to a deployment

1. Inspect the Worker without a profile first. Copy `artifact.sha256` into the profile's `revision` field. Assign a fresh, non-secret `deployment` identifier for each environment and configuration, even if the manifest did not change.
2. Collect controls for that exact deployment and manifest. Each evidence row records the revision and deployment it actually tested. Never relabel an old observation to make it match. Retain the SDK's runtime, ingress, method, path, feature, policy and control requirements.
3. Run the following command using your intended deployment ID independently of the profile.

```bash
node tools/compatibility/report.mjs --bundle "$bundle" --profile "$profile" --deployment "$deployment"
```

A different top-level manifest or deployment rejects the profile. Stale individual observations cannot verify a matching route. Policies distinguish `verified`, `needs-configuration`, `unsupported` and `unknown`. Only supplied observations satisfying all SDK controls can produce `verified`. A host binding is separate from the presence of the packaged HTTP transport. Build logs and static paths cannot certify a route. The operator owns provenance and correspondence with the host. A fingerprint establishes artifact identity, not who deployed it.

## What the scanner knows about JSON

- **anonymous-default** identifies an anonymous generic argument at a serializer call with a nearby null options argument or default options getter. Measure first use separately. Compare against a named, generated contract, including exact bytes when a revision depends on the result.
- **default-disabled** flags a default-options path when the Worker boot configuration disables reflection. Supply explicit metadata and exercise the trimmed build.
- **review-resolver** means an options-based or implicit call needs inspection. Options can already carry a generated resolver. An extension method may use services configured elsewhere.
- **explicit-metadata** means the signature accepts a context or JsonTypeInfo. A directly preceding context property getter is counted separately. Access via a local variable, optional arguments and intervening instructions can obscure this signal.

The report counts JsonSerializerContext subclasses and typed property getters separately from call sites. It cannot infer source generation merely from a type name, prove a non-null metadata value, or predict milliseconds.

## Scope and limits

The inspector uses System.Reflection.Metadata for PE images and the pinned WebCIL 0.0 wrapper. It validates SDK module sizes and hashes and reuses the [pinned runtime checks](../../src/EdgeBridge.Sdk/validate.mjs) against the original loader bytes. It parses the canonical managed assembly literal as data. It requires the SDK consumer layout, at most 128 listed modules totaling 64 MiB, a 1 MiB manifest and at most 128 selected assemblies. The entry assembly and non-framework images are selected by default. Use repeated `--include Simple.Assembly.Name` for names otherwise excluded by the System, Microsoft, netstandard and EdgeBridge.AspNetCore filters.

Managed entry points seed a graph. To analyze one operation or a library without an entry point, select one unique `--root Namespace.Type::Method`. Unknown and overloaded roots fail. Direct calls, constructors, delegate targets, ordinary async state machines and some visible interface implementations contribute possible edges. This is a conservative reading of individual calls, without full data flow. Branches may never execute. Name and signature matching across images can conflate types, and some generic substitutions, explicit implementations, virtual methods, type initializers, DI activations, reflection and JS exports can be missed. Unlinked means the scan found no path, not dead code. Static state detection covers known framework APIs. Arbitrary storage behind an HTTP call is still an HTTP dependency.

Run `bash tests/compatibility-report/run.sh` for the fixture and log/profile controls. Then run `CHECK_REPORT=1 bash experiments/documents/run.sh` for the actual Worker publish. Both run in [repository verification](../../eng/verify.sh). See the [private consumer observations](case-study.md) for what the check found and what it cannot establish.
