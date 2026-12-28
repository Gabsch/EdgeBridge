using System.IO.Pipelines;
using System.Runtime.ExceptionServices;

namespace EdgeBridge.AspNetCore;

// Stream and PipeWriter share one body budget, including unflushed data.
// The optional reservation budget accommodates producers such as Utf8JsonWriter
// that ask for worst-case encoding space before they know the actual byte count.
internal sealed class BufferedWriter(int limit, Func<CancellationToken, Task> start,
    int? maxReservationBytes = null) : PipeWriter
{
    // Keep at most one cleared temporary array per runtime. A lease belongs to
    // one writer until Advance, a replacement reservation, or completion.
    private static byte[]? spare;
    private byte[]? scratch;
    private byte[] bytes = [];
    private int flushed;
    private bool canceled, completed;
    private Exception? failure;
    public int Length { get; private set; }
    public override bool CanGetUnflushedBytes => true;
    public override long UnflushedBytes => Length - flushed;
    public byte[] ToArray() => bytes.AsSpan(0, Length).ToArray();

    public override Memory<byte> GetMemory(int sizeHint = 0)
    {
        if (completed) throw new InvalidOperationException("The response is complete.");
        ArgumentOutOfRangeException.ThrowIfNegative(sizeHint);
        ReleaseScratch();
        int size = Math.Max(1, sizeHint);
        if (size > limit - Length)
        {
            if (maxReservationBytes is not int ceiling || size > ceiling || Length == limit)
                throw ExceededLimit();
            var cached = Interlocked.Exchange(ref spare, null);
            // Clearing a previous large lease on every small write can dominate
            // the tail of a response. Keep clearing proportional to the hint.
            scratch = cached is not null && cached.Length >= size &&
                cached.Length <= ceiling && cached.Length <= 2L * size
                ? cached : new byte[size];
            return scratch;
        }
        EnsureCapacity(size);
        return bytes.AsMemory(Length);
    }

    private void EnsureCapacity(int size)
    {
        if (size > bytes.Length - Length)
        {
            long capacity = Math.Max(Length + size, Math.Max(256, bytes.Length * 2L));
            Array.Resize(ref bytes, (int)Math.Min(limit, capacity));
        }
    }

    public override Span<byte> GetSpan(int sizeHint = 0) => GetMemory(sizeHint).Span;
    public override void Advance(int bytesWritten)
    {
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
        Array.Clear(scratch);
        Interlocked.CompareExchange(ref spare, scratch, null);
        scratch = null;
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
