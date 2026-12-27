# Contributing to EdgeBridge

Start with the Linux quick start in README.md. For a first contribution, try an independent reproduction or one of the experiments in docs/first-issues.md.

1. Explain which ASP.NET Core behavior the change preserves. Keep the Worker adapter, loader changes and optional comparison projects separate.
2. Add a test that would fail on the old behavior. Run both compatibility configurations and the negative control. For runtime changes also test the Mono-only build from a clean checkout.
3. Include the SDK, framework, Node, workerd, V8 and OS versions and the smallest synthetic input that reproduces your result. Label local, hosted and measured results separately. For hosted tests, correlate with the assembly ID of your own build.
4. Keep credentials, private URLs, screenshots with account details, live traffic, generated runtimes and provider manifests out of commits and issue reports. Include only redacted diagnostics.

Original contributions are licensed under the MIT license in LICENSE. Document the provenance of any third-party material in THIRD-PARTY-NOTICES.md.
