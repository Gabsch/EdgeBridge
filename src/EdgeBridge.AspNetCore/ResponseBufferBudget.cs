namespace EdgeBridge.AspNetCore;

/// <summary>One nonblocking response budget for the lifetime of a Fetch server.
/// Counts array capacity and projected body transfer bytes, not total process memory.</summary>
public sealed class ResponseBufferBudget
{
    private long live, peak, denied, abandoned;
    private readonly long[] current = new long[4], high = new long[4];
    public long Limit { get; }
    public long SmallReserve { get; }
    public long Live => Interlocked.Read(ref live);
    public long Peak => Interlocked.Read(ref peak);
    public long Rejected => Interlocked.Read(ref denied);
    public long Abandoned => Interlocked.Read(ref abandoned);

    public ResponseBufferBudget(long limit = 16 * 1024 * 1024, long smallReserve = 1024 * 1024)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(limit);
        if (smallReserve < 0 || smallReserve >= limit)
            throw new ArgumentOutOfRangeException(nameof(smallReserve));
        Limit = limit;
        SmallReserve = smallReserve;
    }

    /// <summary>Instantaneous diagnostic counters. Independent readings can span a concurrent update.</summary>
    public (long Body, long Scratch, long Snapshot, long Transfer) Current => Read(current);
    public (long Body, long Scratch, long Snapshot, long Transfer) HighWater => Read(high);
    private static (long, long, long, long) Read(long[] counters) =>
        (Interlocked.Read(ref counters[0]), Interlocked.Read(ref counters[1]),
         Interlocked.Read(ref counters[2]), Interlocked.Read(ref counters[3]));

    private static void Max(ref long counter, long value)
    {
        long seen;
        while ((seen = Interlocked.Read(ref counter)) < value &&
               Interlocked.CompareExchange(ref counter, value, seen) != seen) { }
    }

    internal const int SmallBytes = 1024;
    internal enum Kind { Body, Scratch, Snapshot, Transfer }

    private bool TryCharge(Kind kind, long size, bool small)
    {
        var ceiling = small ? Limit : Limit - SmallReserve;
        long before;
        do
        {
            before = Live;
            if (size > ceiling - before)
            {
                Interlocked.Increment(ref denied);
                return false;
            }
        } while (Interlocked.CompareExchange(ref live, before + size, before) != before);
        Max(ref peak, before + size);
        Max(ref high[(int)kind], Interlocked.Add(ref current[(int)kind], size));
        return true;
    }

    private void Return(Kind kind, long size)
    {
        Interlocked.Add(ref current[(int)kind], -size);
        Interlocked.Add(ref live, -size);
    }

    // One writer per invocation. Different owners may enter the budget concurrently.
    // The Worker releases only on its own turn, including terminal retirement.
    internal sealed class Lease(ResponseBufferBudget budget, bool transfer) : IDisposable
    {
        private readonly long[] held = new long[4];
        private bool closed;
        public bool Denied { get; private set; }
        // A hint for choosing an allocation strategy only. Every allocation
        // still needs its own atomic charge, even if a sibling has just freed space.
        public bool BulkWouldExceed(int capacity) => capacity > budget.Limit - budget.SmallReserve - budget.Live;

        public void Charge(Kind kind, int size)
        {
            ObjectDisposedException.ThrowIf(closed, this);
            if (Denied) throw new CapacityException();
            if (size == 0) return;
            Reserve(kind, size, size <= SmallBytes);
            if (kind == Kind.Snapshot && transfer)
            {
                // Two UTF-16 Base64 payloads plus the decoded body. This is a
                // reservation model, not an assertion about VM string layouts.
                Reserve(Kind.Transfer, 16L * ((size + 2L) / 3) + size, size <= SmallBytes);
            }
        }

        private void Reserve(Kind kind, long size, bool small)
        {
            if (!budget.TryCharge(kind, size, small))
            {
                Denied = true;
                throw new CapacityException();
            }
            held[(int)kind] += size;
        }

        public void Release(Kind kind, int size)
        {
            if (closed || size == 0) return;
            held[(int)kind] -= size;
            budget.Return(kind, size);
        }

        public void Dispose()
        {
            if (closed) return;
            closed = true;
            for (int i = 0; i < held.Length; i++)
                if (held[i] != 0) budget.Return((Kind)i, held[i]);
        }

        public void Retire()
        {
            if (closed) return;
            // Already admitted siblings can still allocate after retirement.
            // Quarantine these charges until the server itself is discarded.
            closed = true;
            Interlocked.Add(ref budget.abandoned, held.Sum());
        }
    }

    internal sealed class CapacityException() : InvalidOperationException("Response buffer capacity exhausted.");
}
