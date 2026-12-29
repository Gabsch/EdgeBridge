# Contributing to EdgeBridge

Start with the [roadmap](ROADMAP.md) and [issue guide](docs/first-issues.md). Create a branch from `main` and submit a pull request. Keep the original `runtime/`, `controls/` and `evidence/` trees available as the comparison baseline. Use disposable copies for instrumented tests.

On Linux x64, run `npm ci --prefix eng --ignore-scripts --no-audit --no-fund` and `bash eng/verify.sh` from the repository root. See the [README](README.md) for toolchain versions. Expected negative controls must identify the specific failure. An unrelated error or timeout is a failed test.

1. Explain which ASP.NET Core behavior the change preserves. Keep the Worker adapter, loader changes and optional comparison projects separate.
2. Add a test that would fail on the old behavior. Run both compatibility configurations and the negative control. For runtime changes also test the Mono-only build from a clean checkout.
3. Include the SDK, framework, Node, workerd, V8 and OS versions and the smallest synthetic input that reproduces your result. Label local, hosted and measured results separately. For hosted tests, correlate with the assembly ID of your own build.
4. Keep credentials, private URLs, screenshots with account details, live traffic, generated runtimes and provider manifests out of commits and issue reports. Include only redacted diagnostics.

For changes to the hosting boundary, follow [Cloudflare → Microsoft → EdgeBridge](docs/decisions/0011-providers.md). In the PR, explain which work the configured platform can handle, which Microsoft implementation and tests cover the remainder, and what still requires bridge code. Compare equivalent behavior first. Separate avoided invocations from improvements to a managed request.

Original contributions are licensed under the MIT license in LICENSE. Document the provenance of any third-party material in THIRD-PARTY-NOTICES.md.
