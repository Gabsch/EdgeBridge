using System.IO.Pipelines;
using static EdgeBridge.AspNetCore.ResponseBufferBudget;
using System.Runtime.ExceptionServices;

namespace EdgeBridge.AspNetCore;

// Stream and PipeWriter share one body budget, including unflushed data.
// The optional reservation budget accommodates producers such as Utf8JsonWriter
// that ask for worst-case encoding space before they know the actual byte count.
internal sealed class BufferedWriter(Lease lease, int limit, Func<CancellationToken, Task> start,
    int? maxReservationBytes = null) : PipeWriter
{
    private byte[]? scratch;
    private byte[] bytes = [];
    private int flushed;
    private bool canceled, completed;
    private Exception? failure;
    public int Length { get; private set; }
    public override bool CanGetUnflushedBytes => true;
    public override long UnflushedBytes => Length - flushed;
    public byte[] ToArray()
    {
        lease.Charge(Kind.Snapshot, Length);
        return bytes.AsSpan(0, Length).ToArray();
    }

    public void ReleaseBody()
    {
        lease.Release(Kind.Body, bytes.Length);
        bytes = [];
    }

    private byte[] Allocate(Kind kind, int length)
    {
        try { lease.Charge(kind, length); }
        catch (CapacityException error)
        {
            Complete(error);
            throw;
        }
        try { return new byte[length]; }
        catch
        {
            lease.Release(kind, length);
            throw;
        }
    }

    public override Memory<byte> GetMemory(int sizeHint = 0)
    {
        if (lease.Denied) ThrowIfFaulted();
        if (completed) throw new InvalidOperationException("The response is complete.");
        ArgumentOutOfRangeException.ThrowIfNegative(sizeHint);
        ReleaseScratch();
        int size = Math.Max(1, sizeHint);
        if (size > limit - Length)
        {
            // Even at the committed limit the producer may request another
            // span and leave it unused. Advance enforces the byte limit.
            if (maxReservationBytes is not int ceiling || size > ceiling)
                throw ExceededLimit();
            scratch = Allocate(Kind.Scratch, size);
            return scratch;
        }
        // A producer can ask for its next segment even after the last byte.
        // Under pressure defer crossing the small-response boundary until
        // Advance actually commits data. Charge this temporary span too.
        if (bytes.Length <= SmallBytes && size <= SmallBytes && size > SmallBytes - Length &&
            lease.BulkWouldExceed(Capacity(size)))
        {
            scratch = Allocate(Kind.Scratch, size);
            return scratch;
        }
        EnsureCapacity(size);
        return bytes.AsMemory(Length);
    }

    private int Capacity(int size)
    {
        int required = Length + size;
        long growth = Math.Max(required, Math.Max(256, bytes.Length * 2L));
        // Doubling an odd-sized buffer must not itself consume the bulk pool.
        return (int)Math.Min(required <= SmallBytes ? Math.Min(limit, SmallBytes) : limit, growth);
    }

    private void EnsureCapacity(int size)
    {
        if (size > bytes.Length - Length)
        {
            // Both arrays are live during the copy. Admit the entire replacement.
            var replacement = Allocate(Kind.Body, Capacity(size));
            bytes.AsSpan(0, Length).CopyTo(replacement);
            var prior = bytes.Length;
            bytes = replacement;
            lease.Release(Kind.Body, prior);
        }
    }

    public override Span<byte> GetSpan(int sizeHint = 0) => GetMemory(sizeHint).Span;
    public override void Advance(int bytesWritten)
    {
        if (lease.Denied) ThrowIfFaulted();
        if (completed) throw new InvalidOperationException("The response is complete.");
        if ((uint)bytesWritten > (scratch?.Length ?? bytes.Length - Length))
        {
            var error = new ArgumentOutOfRangeException(nameof(bytesWritten));
            Complete(error);
            throw error;
        }
        if (scratch is not null)
        {
            if (bytesWritten > limit - Length) throw ExceededLimit();
            EnsureCapacity(bytesWritten);
            scratch.AsSpan(0, bytesWritten).CopyTo(bytes.AsSpan(Length));
            ReleaseScratch();
        }
        Length += bytesWritten;
    }

    private InvalidOperationException ExceededLimit()
    {
        var error = new InvalidOperationException("Response body exceeds limit.");
        Complete(error); // A caught overflow must never publish a partial reply.
        return error;
    }

    private void ReleaseScratch()
    {
        if (scratch is null) return;
        // No isolate-wide spare can outlive its reservation.
        var length = scratch.Length;
        scratch = null;
        lease.Release(Kind.Scratch, length);
    }

    public override void CancelPendingFlush() => canceled = true;
    public override void Complete(Exception? exception = null)
    {
        // A later normal Complete from the server must not erase a producer failure.
        failure ??= exception;
        completed = true;
        ReleaseScratch();
    }

    public void ThrowIfFaulted()
    {
        if (failure is not null) ExceptionDispatchInfo.Throw(failure);
    }

    public override async ValueTask<FlushResult> FlushAsync(CancellationToken cancellationToken = default)
    {
        if (canceled)
        {
            canceled = false;
            return new FlushResult(isCanceled: true, isCompleted: completed);
        }
        await start(cancellationToken);
        flushed = Length;
        return new FlushResult(isCanceled: false, isCompleted: completed);
    }
}
