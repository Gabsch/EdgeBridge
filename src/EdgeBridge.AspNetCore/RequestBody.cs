using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace EdgeBridge.AspNetCore;

// The transport has already enforced its immutable admission cap. Routing can
// set a separate application limit until the first read. Keep the stream
// forward-only so EnableBuffering can install its own bounded rewind buffer.
internal sealed class RequestBody(byte[] bytes, int limit) : Stream, IHttpMaxRequestBodySizeFeature
{
    private ReadOnlyMemory<byte> remaining = bytes;
    private long? maximum = limit;
    private bool disposed;

    public bool IsReadOnly { get; private set; }
    public long? MaxRequestBodySize
    {
        get => maximum;
        set
        {
            if (value < 0) throw new ArgumentOutOfRangeException(nameof(value));
            if (IsReadOnly) throw new InvalidOperationException("Request body reading has already started.");
            maximum = value;
        }
    }

    public override bool CanRead => !disposed;
    public override bool CanWrite => false;
    public override bool CanSeek => false;
    public override long Length => throw new NotSupportedException();
    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }
    public override void Flush() => throw new NotSupportedException();
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override int Read(byte[] buffer, int offset, int count) =>
        throw new InvalidOperationException("Synchronous request reads are unavailable. Use ReadAsync.");

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken token) =>
        ReadAsync(buffer.AsMemory(offset, count), token).AsTask();

    public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        if (token.IsCancellationRequested) return ValueTask.FromCanceled<int>(token);
        IsReadOnly = true;
        // The entire payload is known, even if Fetch did not supply Content-Length.
        // A rejected read consumes nothing, so a retry cannot expose partial data.
        if (remaining.Length > maximum)
            return ValueTask.FromException<int>(new BadHttpRequestException(
                "Request body exceeds the application limit.", StatusCodes.Status413PayloadTooLarge));

        int count = Math.Min(remaining.Length, buffer.Length);
        remaining[..count].CopyTo(buffer);
        remaining = remaining[count..];
        return ValueTask.FromResult(count);
    }

    protected override void Dispose(bool disposing)
    {
        disposed = true;
        remaining = default;
        base.Dispose(disposing);
    }
}
