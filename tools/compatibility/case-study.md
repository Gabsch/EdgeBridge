# Did the report find the measured first-use cost?

**Yes, it located the call.** The [first consumer study](../../experiments/documents/case-study.md) measured a fictional document workflow. Its first version in this comparison spent a median 479 ms serializing the revision input on first use and 7 ms on repeat in disposable instrumented builds. The original 4.3 second hosted observation had no matching server trace.

For #34, the inspector scanned two **unmodified** private SDK bundles offline on Linux x64 with .NET SDK 10.0.405, Mono 10.0.16 and Node 24.24.0. Neither build needed source restoration, credentials at runtime, tool calls, user documents or a new deployment. No application-specific lookup or method name selected the roots. Both used the managed entry point. The redacted run produced the same numeric locations and classifications as the local symbol run.

| Observation | Measured build | Later build |
| --- | ---: | ---: |
| Validated server modules | 13 | 15 |
| Selected managed images | 4 | 4 |
| Methods inspected | 4,781 | 5,003 |
| Methods on possible paths | 855 | 915 |
| JSON context types | 3 | 4 |
| Typed metadata getters | 110 | 116 |
| JSON calls on possible paths | 9 | 14 |
| Calls with explicit metadata parameters | 7 | 10 |
| Anonymous inputs using default options | 2 | 2 |
| Other resolver reviews | 0 | 2 |

The boot configuration enabled JSON reflection in both builds. The two highest-priority locations were the previously measured revision serializer and a separate proposal fingerprint serializer. The application module containing both was byte-identical across the two bundles. The additional fingerprint finding has no isolated performance measurement. One options-based export previously lacked a path from the entry point and gained one in the later build. Its resolver is unknown. A generated context elsewhere in the program cannot settle that question.

The [synthetic regression](../../tests/compatibility-report/fixture/Program.cs) uses a different application and no private source. It puts a revision shape and a metadata-backed alternative in the same assembly. Tests require the distinction even across an async delegate, and deliberately leave an async overload unused. The [document workflow](../../experiments/documents/README.md) supplies a second, freshly published WebCIL control with the reflection switch off.

This is a way to prioritize measurement and compatibility testing. It does not show that default JSON always dominates startup, that switching serializers would recover the measured interval or that an entire hosting route is ready to deploy.
