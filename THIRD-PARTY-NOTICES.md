# Third-party notices

EdgeBridge distributes source, test fixtures and redacted observations. Its MIT license covers original contributions. The repository excludes generated runtime bundles, downloaded packages and provider configuration.

## Local SDK packaging

The four local NuGet packages include the project license and these notices.
The server package includes the original EdgeBridge server assembly. The
other packages supply source, build targets and JavaScript. The packages do
not bundle Microsoft framework assemblies or a Mono binary.

A consumer publish builds a separate Worker that contains upstream code.
Keep the adjacent `edgebridge-notices` directory with distributed outputs.
It contains the project license and notices, .NET SDK license and notices,
Mono runtime pack license and notices, and WebAssembly SDK pack notices.
Check each application's own dependencies separately before distribution.

## Microsoft .NET

The main lab uses the .NET SDK 10.0.405, Mono browser-wasm 10.0.16 and the matching ASP.NET Core shared framework. The build adjusts a local copy of the generated JavaScript loader, stages the native module unchanged and embeds trimmed WebCIL data. The SDK and runtime packs supply their own license and third-party notices. Review those for the exact build and preserve applicable notices when distributing generated output. The following is the SDK license.

```text
The MIT License (MIT)

Copyright (c) .NET Foundation and Contributors

All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Workers 0.2.0

Only the comparison projects in `controls/aspnet-poc` and `controls/browser-poc` depend on the NuGet package by Iñigo Ruiz-Salinas. The ASP.NET comparison bundler follows the package's build task invocation pattern. Upstream project `iruizsalinas/workers`, revision `24c652f61fe29bfbf2475b62b536c473523c713f`.

```text
MIT License

Copyright (c) 2026 Iñigo Ruiz-Salinas

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Test tools

Cloudflare workerd and Node.js are separately installed tools. The Linux quick start uses the npm package `@cloudflare/workerd-linux-64` version `1.20261217.1`. No test tool binaries are included.

## Optional Microsoft routing and MVC authorization fixtures

[The upstream experiment](experiments/upstream/README.md) downloads pinned
ASP.NET Core test sources from the .NET Foundation and contributors under
the [MIT license](https://github.com/dotnet/aspnetcore/blob/da0018c2d2c9d66ceb4a1e4427b1e786c1554d1b/LICENSE.txt).
The driver verifies and retains that license with the temporary sources.
The upstream classes, fixtures and applications are fetched on demand.
They are excluded from the SDK. Locked test dependencies retain their own licenses.
