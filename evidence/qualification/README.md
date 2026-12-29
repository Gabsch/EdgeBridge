# Two independent hosted observations

**29 December 2026.** A scheduled Worker called the original ASP.NET Core Lab through a private Cloudflare service binding. Both responses matched the same seven modules replayed on local workerd. A separate SDK build on private ChatGPT Sites also passed both challenges. Compare each deployment with its own local build.

| Challenge | C# | Async C# and ASP.NET Core | HTTP / route | Direct sequence / scope | Sites scope | Disposals per request |
| --- | --- | --- | --- | --- | --- | --- |
| `Edge37` | `73EGDE` | `773EGDE` | 200 / 200 | 1 / 1 | 73 | 1 |
| `Worker92` | `29REKROW` | `729REKROW` | 200 / 200 | 4 / 2 | 74 | 1 |

Run `node evidence/check.mjs` from the repository root. The [offline checks](check.mjs) compare the direct pair, manifests, module digests and Orders results with the [local rehearsal](../../deploy/cloudflare/local-evidence.json), then check the recorded Sites outcomes and totals. They check consistency. They cannot authenticate the original host, reproduce a live invocation or establish performance.

## Direct Workers

[Direct capture](direct.json) at 05:13 UTC. The clean [application source](https://github.com/Gabsch/EdgeBridge/commit/e8a3d2c110a5cd6d0ae64bc464fa984a4126b6f8) passed `bash test.sh` for the integrated Lab and the Mono-only control. The [staging tools](https://github.com/Gabsch/EdgeBridge/pull/66) prepared the integrated Lab and an independent SDK Orders consumer. See [the reproduction procedure](../../deploy/cloudflare/README.md) for tool versions, module layout, private bindings and verification.

1. Rehearse locally with `--orders`. Use the same staged output for upload. This run used Linux x64, SDK 10.0.405, .NET and ASP.NET Core 10.0.16, Node 24.24.0, workerd 2026-12-17 and Wrangler 4.177.0 for dry runs. The Lab replay and both direct responses reported assembly ID `c991c8ab-cc5e-44f6-a75f-01fece3d86c1`.
2. On the authorized account, the multipart script API took the original modules without a runtime patch. All four services used compatibility date `2026-01-01`. Only Orders set flags, `new_module_registry` and `enable_request_signal`. Orders bound `ORIGIN` to a separate inventory Worker. A scheduled caller bound `LAB` and `ORDERS` to the two applications. It had no fetch handler. Public and preview URLs stayed disabled. All 23 downloaded modules matched staged SHA-256 digests, including seven Lab, thirteen Orders, one inventory and two caller modules.
3. For a fresh run, put the [capture helper](../../deploy/cloudflare/capture.mjs) beside a private caller like the one below. Set a short UTC deadline in milliseconds and the assembly ID from **that** rehearsal. Check settings before enabling a temporary schedule. Retain the allowlisted result and event summaries. Remove the schedule, caller, applications and inventory, then verify removal.

```js
import { capturePair, checkOrders } from './capture.mjs';

export default {
  async scheduled(controller, env) {
    controller.noRetry();
    const deadline = Number(env.EXPIRES_MS);
    if (!Number.isSafeInteger(deadline) || Date.now() >= deadline) return;
    if (!env.LOCAL_ASSEMBLY_ID) throw Error('Provide the same-build assembly ID');
    const lab = await capturePair(env, env.LOCAL_ASSEMBLY_ID);
    const orders = await checkOrders(env);
    console.log(JSON.stringify({ lab, orders }));
  }
};
```

This example uses bindings for the deadline and assembly ID. The recorded caller embedded both values and isolated errors from the two checks. To run the standalone verifier, extract only `observed.lab` from the capture and use the matching staged reference.

The caller observed Orders statuses **405, 201, 409, 502, 201** in request order. They cover an empty POST to a GET route, success, a conflict, an inventory 503 mapped to 502 and recovery. This checks the default Base64 SDK path with a real service binding.

A local remote proxy attempt failed name resolution even on the JS control. Cloudflare rejected the first trigger with error 10063 until the account had a `workers.dev` subdomain. The first short schedule window yielded no events. Only the subsequent scheduled invocation counts. All temporary services and the trigger were removed. The account-level subdomain remains. No public ingress or custom DNS was exercised.

Two Lab events recorded **664 and 9 ms CPU**, with 676 and 13 ms elapsed. Events are listed in delivery order. Both responses were HTTP 200 and the record contains no event-to-request correlation. The samples cannot identify a cold start, isolate reuse, typical latency, billing or capacity.

## Private ChatGPT Sites

[Sites capture](sites.json) summarizes revision 8 using [the SDK change in #65](https://github.com/Gabsch/EdgeBridge/pull/65), opt-in binary transfer and an in-Worker inventory fixture. The assembly ID `093fa702-2fda-4736-984c-4b83aa123bd8` matched four local replays. A 65,536-byte request echoed exactly, 65,537 bytes returned an empty 413 before scope creation, and 262,144 bytes of UTF-8 output matched.

| Run | Passed | Failed | Inconclusive | Isolates seen |
| --- | ---: | ---: | ---: | ---: |
| API 1 | 20 | 0 | 1 | 3 |
| API 2 | 17 | 0 | 4 | 4 |
| API 3 | 17 | 0 | 4 | 3 |
| Owner browser report | 17 | 0 | 4 | 4 |
| Total observations | 71 | 0 | 13 | |

The API client ran the same checks as the served script. All 21 cases passed at least once across the three API runs. No single run established every condition. Some cases require overlap, continuity or cleanup on the same isolate. The browser report supplies totals only. These observations cannot establish a hosted binary speedup or qualify the combined pressure and cancellation workload on direct Workers.
