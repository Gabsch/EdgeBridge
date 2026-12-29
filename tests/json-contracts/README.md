# Generated JSON transport contracts

From the repository root, use the [pinned development tools](../../README.md#run-all-development-checks) and run

```bash
bash tests/json-contracts/run.sh
```

The [consumer harness](../../experiments/consumer.sh) packs the local SDK in a disposable checkout. Its initial restore needs the three pinned Microsoft packages or a populated NuGet cache. The test application uses a fresh offline feed. The same application DLL must reach both launchers before linking. Reflection defaults are disabled on both hosts.

## What the test proves

The driver sends 19 loopback requests to each of Kestrel, the published Mono Worker in workerd and that Worker with `nodejs_compat`. No hosted deployment is involved.

* **Wire bytes.** Four accepted forecasts compare a metadata reference with a dedicated generated writer and a mixed context that registers the shared type explicitly. The driver checks the response against independent UTF-8 bytes. Those fixtures cover member order, omitted nulls, a required nullable advisory, Unicode and escaping.
* **Strict input.** Thirteen invalid forecasts must reach the application's rejection path. The driver requires both HTTP 400 and the application's response body. Cases include malformed input, trailing data, duplicate and unknown members, wrong casing, missing constructor arguments and a null value for a required string.
* **Reader regression.** Before and after the batch, the same snapshot reader accepts an omitted override. Populating it triggers an expected `InvalidOperationException` naming both `WriteFirst` and `Settings`. Reversing the declarations or explicitly registering the shared type in both modes preserves the populated read.

The [compatibility inspector](../../tools/compatibility/README.md) must identify the same single relationship in the desktop DLL and the final trimmed Worker. Its default report must omit application symbols and agree with the SDK's publish report. A writer-only context used independently for output is a passing control.

## Extending the fixture

Add accepted pairs and rejected cases to [verify.mjs](verify.mjs). Write expected bytes independently of the serializers under test. Exercise both omitted and populated optional members. When updating the pinned SDK, revisit the expected failure in [WeatherApi.cs](WeatherApi.cs) and the corresponding finding in [inspect.mjs](inspect.mjs) together. Declaration order is a test variable. Relying on it in application code would make the application sensitive to generator changes.
