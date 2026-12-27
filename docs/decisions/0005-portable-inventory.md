# 0005. One inventory client and two HTTP launchers

The application contract consists of one endpoint, its services, DTOs and
middleware in [SharedApi](../../samples/SharedApi). The POST handler is unchanged
from the HTTP v1 experiment. The order service now waits for stock before
issuing a synthetic receipt. See the [run instructions](../../samples/README.md)
and [25-case matrix](../results/portability.json).

## What varies

Kestrel opens a loopback connection with HttpClient. The Worker uses the
existing request-owned pair of host operations. Both return inventory text
to the same scoped InventoryClient. The ASP.NET Core cancellation token
reaches both transports. A cancellation bypasses the inventory error mapping
and is observed again by the shared middleware.

Kestrel and workerd run the 25 HTTP cases using equivalent synthetic catalogues.
The [socket tests](../../tests/compatibility/cancel.mjs) then use one independent
HTTP origin implementation for all three local configurations. No external
network access is required. The Worker assembly is compared byte for byte
with the native build's shared application before trimming. The check rejects
a Worker containing a Kestrel assembly.

## Separating three cancellation observations

1. **Local TCP reset.** An origin holds A before headers or after the first
   byte. B has already received one byte of its own response. The test resets
   A, waits for upstream closure, both managed cancellation observations and
   scope disposal, then releases B. B and a fresh order must succeed. Both
   workerd configurations also verify that no request-owned work remains.
2. **Hosted controlled overlap.** A private diagnostic driver holds two
   inventory operations in one Worker isolate. It aborts only A's inner
   Request.signal. A must finish before B receives the rest of its stock count.
   Both phases, recovery and zero pending work were verified. This exercises
   two managed requests within one outer Worker invocation.
3. **Hosted client disconnect.** The private Site forwards an actual order
   request with its original signal. A bounded fixture holds inventory
   for 5.2 seconds. For both phases the client closed at 4.5 seconds.
   An independent query using the trial marker retrieved the correlated
   in-memory observation from the same isolate. The request signal fired,
   the dispatcher canceled the owner and the inventory operation stopped.
   The managed dependency and middleware each logged cancellation once,
   followed by one disposal. The internal status 499 is diagnostic.
   The disconnected client received no HTTP status. A connected control
   waited for release and received 201.

Initial shorter client timeouts yielded no matching record. Missing observations
are inconclusive because the request may never arrive or the query may hit
another isolate. The two observed canceled requests shared an isolate. The
first completion still saw one other owner and the last saw none. The connected
control ran on a different isolate. Same-isolate sibling survival is covered
by the controlled test and local sockets.

## Limits

Hosted inventory is an instrumented in-memory stream. The experiment does
not measure outbound internet access, data durability, throughput or another
provider's disconnect policy. Hosted observations are manual and recorded
separately. CI replays the local tests without deployment credentials.
Independent direct Workers reproduction remains in #1.
