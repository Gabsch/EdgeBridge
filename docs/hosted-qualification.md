# Private Sites qualification, 28 December 2026

The private lab built the Orders launcher from `d3730c818b171e607a4a1b7e5a288c61704a5897` with additional diagnostic routes and the opt-in named client. SDK 10.0.405, browser-wasm .NET 10.0.16, Linux x64 and Node 24.24.0. The entry assembly ID `88aef030-8ad7-49f4-908f-31f5b076fd79` matched between the deployed build and its local replay. The lab compares SharedApi.dll byte for byte before trimming. Never compare assembly IDs between independent rebuilds.

The wrapper supplies a fixed synthetic HTTP responder on Sites. A separate local Worker implements the responder in the binding tests. The hosted probe tests the managed handler, owner dispatch and cancellation with a fixture. It cannot certify a hosted HTTP_ORIGIN service binding.

| Environment | Result |
| --- | --- |
| Local Kestrel vs workerd 2026-12-17, with and without Node compatibility | 25 parity cases on each, distinct scopes disposed once |
| Local deployment wrapper, same two modes, fixture and separate binding | 13 runtime calls in each of four configurations, with zero final outstanding operations |
| Sites run 1 | 17 pass, 1 inconclusive. The fault pair split across isolates. |
| Sites run 2 | 16 pass, 2 inconclusive. No observed same-isolate HTTP overlap with the canceled call. Different-input isolation pair split across isolates. |
| Sites run 3 | 17 pass, 1 inconclusive. Completion failure and recovery lacked a common observed isolate. |

The same 18 groups ran three times over the private API with fresh synthetic challenges, 29 calls per run. Direct response assertions gave 50 passes, no failures and four inconclusive groups. Each group passed at least once. None of those three runs proved every condition simultaneously. The Worker log query returned no events.

1. Check two inputs against the managed and async outputs, response status, matching assembly and scope disposal.
2. Dispose a pending 35 ms timer and request a 100 ms managed delay in a different invocation, immediately and after a 150 ms pause. Require ordered events on the same isolate, one host and distinct scopes. Check CancelAfter, PeriodicTimer and WaitAsync. All three runs passed these timer checks.
3. Overlap three named HTTP calls with one client timeout, verify each echo, prove overlap using per-isolate start and finish events, then recover. Runs 1 and 3 observed one and two overlapping peers respectively.
4. Exercise empty and zero-byte POST to the GET route (405 with Allow), two JSON orders (201), controlled cancellation before headers and during a body read (499 with successful sibling and recovery), twin inputs, distinct inputs and one synthetic upstream failure (502 with sibling 200).
5. Check completion failure (500), recovery (200) and zero active owners and pairs on the observed status route. A different isolate cannot prove recovery on the original instance.

These are invocation-level observations. The tests do not establish idle execution, total memory safety, client TCP disconnect behavior on this build, live cookies, direct Cloudflare deployment or provider-wide guarantees. The [29 December follow-up](../evidence/qualification/README.md) completed #1 on a separate deployment. Combined resource qualification remains open.
