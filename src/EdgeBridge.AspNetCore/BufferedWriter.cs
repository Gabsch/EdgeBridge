using System.IO.Pipelines;
using System.Runtime.ExceptionServices;

namespace EdgeBridge.AspNetCore;

// Stream and PipeWriter share one allocation budget, including unflushed data.
// A Stream-only guard would allow writers to buffer indefinitely before Flush.
internal sealed class BufferedWriter(int limit, Func<CancellationToken, Task> start) : PipeWriter
{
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
        int size = Math.Max(1, sizeHint);
        if (size > limit - Length) throw new InvalidOperationException("Response body exceeds limit.");
        if (size > bytes.Length - Length)
        {
            long capacity = Math.Max(Length + size, Math.Max(256, bytes.Length * 2L));
            Array.Resize(ref bytes, (int)Math.Min(limit, capacity));
        }
        return bytes.AsMemory(Length);
    }

    public override Span<byte> GetSpan(int sizeHint = 0) => GetMemory(sizeHint).Span;
    public override void Advance(int bytesWritten)
    {
        if (completed) throw new InvalidOperationException("The response is complete.");
        if ((uint)bytesWritten > bytes.Length - Length) throw new ArgumentOutOfRangeException(nameof(bytesWritten));
        Length += bytesWritten;
    }

    public override void CancelPendingFlush() => canceled = true;
    public override void Complete(Exception? exception = null)
    {
        // A later normal Complete from the server must not erase a producer failure.
        failure ??= exception;
        completed = true;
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
