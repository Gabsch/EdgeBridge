# Request isolation experiment

From the repository root, after building the **integrated** runtime in a fresh
working directory, keep the same absolute `WORKERD`, `DOTNET_ROOT` and
`IN_PROCESS_WASM` environment settings used for that build. On Linux run

```bash
bash tests/isolation/run.sh /absolute/path/to/the/built/runtime
```

The argument is the directory containing `manifest.json`, `dist/server/`
and the original project sources. It remains unchanged. The script hashes the
seven modules against the build's own manifest, checks that the Worker entry
matches the source and injects fixture code only into temporary copies. Each
injection checks its source anchor. A changed adapter fails preparation rather
than silently skipping a test. Local tests use GNU timeout and workerd with
2026-01-01 compatibility, first in default mode and then with nodejs_compat.

## Two levels of evidence

1. **Baseline** keeps the original published managed assemblies. A test version
   of the JS import issues service-bound requests, retaining a response body.
   The adapter reads the correct body after the managed dispatch resolves.
   `ISOLATION_MANAGED=0` runs this level alone.
2. **Managed** recompiles a disposable copy using the original SDK settings.
   C# now calls the same JS import a second time *inside* the continuation
   after its first await. That second call reads the earlier response body.
   A test-only observer records the actual scope ID on each disposal, including
   exception paths. This instrumented assembly has a different identity.

The runner sends A to the actual ASP.NET Core route. A second Worker accepts
the outbound service call and parks it behind a barrier. The runner waits
for that acknowledgement, starts B and fully reads B before releasing A.
The origin polls ordinary state within its own isolate. Ordering depends on
the explicit barriers, not guessed network latency. A one-second sleep alone
would never release the barrier. A failed gate is bounded by the fixture's
poll budget and each workerd invocation has a 25-second wall-clock limit.

Three pairs cover successful resumption, origin HTTP 503 and canceling an
in-flight service call owned by A using AbortController. Each pair is followed
by another verified request. A 500 for the fault or abort is expected because
the lab maps unhandled errors to a generic 500. Check for the final PASS of
each configuration. A 500 on a success path, lost stream, crossed payload,
shared request scope, missing or double disposal, or missing AbortError fails.

This is local service-binding I/O. It does not exercise public networking,
production dispatch, inbound client disconnects, request cancellation during
startup or the ASP.NET RequestAborted token. The check of unread response
handles covers this fixture's inventory only. It cannot certify runtime-wide
cleanup or establish that the internal Mono continuation pump is necessary.

## Reproduce the failing control

```bash
ISOLATION_DIRECT_CONTROL=1 bash tests/isolation/run.sh /absolute/path/to/the/built/runtime
```

This runs both positive suites and an additional **direct** negative control
in each compatibility mode, using the exact same instrumented managed files.
The control succeeds only if workerd exits 1, the trace identifies A's pump
resuming B, B's own stream read raises workerd's cross-request I/O error, and
the runner reports B returned HTTP 500. A timeout, loader error or unexpected
success fails the control.

The original unforced experiment exhibited a scheduling race. While request A
was suspended, A's call to `_mono_background_exec()` ran B's continuation.
B's managed input and scope were still correct. B attempted to read its own
origin response from A's I/O context and workerd rejected the read. The
instrumented suites make the interleaving repeatable by withholding B's first
pump turn until the second import starts. Both variants assert the caller
identity in the stack of the synchronous pump. The baseline uses normal
scheduling.

The queued variant submits a read job from the managed continuation. B's own
`settle` loop takes that job and reads the body from its original fetch context.
The observed result is limited to this one operation in this fixture. Keys
are unique synthetic inputs. Its module-level maps, request tracing and
diagnostic endpoint belong only in the temporary test Worker. A real adapter
would need independent invocation IDs, bounded work, cleanup on disconnect,
and coverage of every request-bound operation. Never use user input as the
owner identity in such an adapter.
