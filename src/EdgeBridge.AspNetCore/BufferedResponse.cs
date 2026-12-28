using System.Globalization;
using System.IO.Pipelines;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace EdgeBridge.AspNetCore;

// Starting freezes the observable HTTP metadata. The host receives one snapshot
// only after the pipeline and all completion callbacks have finished successfully.
internal sealed class BufferedResponse : IHttpResponseFeature, IHttpResponseBodyFeature
{
    private readonly Stack<Func<Task>> starting = new(), completed = new();
    private readonly BufferedWriter writer;
    private HeaderDictionary headers = new();
    private int status = StatusCodes.Status200OK;
    private string? reason;
    private Task? start;
    private bool inCallback;

    public BufferedResponse(ResponseBufferBudget.Lease lease, int maxBytes, int? maxReservationBytes = null)
    {
        writer = new BufferedWriter(lease, maxBytes, StartForFlushAsync, maxReservationBytes);
        Stream = writer.AsStream(leaveOpen: true);
    }

    public bool HasStarted { get; private set; }
    public int StatusCode
    {
        get => status;
        set { EnsureMutable(); status = value; }
    }
    public string? ReasonPhrase
    {
        get => reason;
        set { EnsureMutable(); reason = value; }
    }
    public IHeaderDictionary Headers
    {
        get => headers;
        set
        {
            EnsureMutable();
            headers = value as HeaderDictionary ?? new HeaderDictionary(
                value.ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.OrdinalIgnoreCase));
        }
    }
    public Stream Stream { get; }
    public PipeWriter Writer => writer;
    Stream IHttpResponseFeature.Body
    {
        get => Stream;
        set => throw new NotSupportedException("Use IHttpResponseBodyFeature for response writes.");
    }

    private void EnsureMutable()
    {
        if (HasStarted) throw new InvalidOperationException("The response has already started.");
    }

    public void OnStarting(Func<object, Task> callback, object state)
    {
        EnsureMutable();
        starting.Push(() => callback(state));
    }

    public void OnCompleted(Func<object, Task> callback, object state) =>
        completed.Push(() => callback(state));

    // A callback may supply the response body. Its flush is local to the
    // buffer. Only the outer start runs callbacks and freezes the metadata.
    private Task StartForFlushAsync(CancellationToken token)
    {
        if (!inCallback) return StartAsync(token);
        token.ThrowIfCancellationRequested();
        return Task.CompletedTask;
    }

    public Task StartAsync(CancellationToken token = default)
    {
        token.ThrowIfCancellationRequested();
        if (inCallback) throw new InvalidOperationException("Cannot start a response inside OnStarting.");
        return start ??= RunStartingAsync();
    }

    private async Task RunStartingAsync()
    {
        inCallback = true;
        try
        {
            while (starting.TryPop(out var callback)) await callback();
            if (status is < 200 or > 599) throw new NotSupportedException("Expected a final HTTP status.");
            headers.IsReadOnly = true;
            HasStarted = true;
        }
        finally { inCallback = false; }
    }

    public void DisableBuffering() => throw new NotSupportedException("Streaming is unavailable.");
    public Task SendFileAsync(string path, long offset, long? count, CancellationToken token = default) =>
        throw new NotSupportedException("SendFile is unavailable.");

    public async Task CompleteAsync()
    {
        writer.ThrowIfFaulted();
        await StartAsync();
        writer.Complete();
        writer.ThrowIfFaulted(); // OnStarting may itself have faulted the writer.
    }

    public FetchReply Snapshot(bool head, HeaderBudget budget)
    {
        var suppress = head || status is 204 or 205 or 304;
        var fields = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var (name, values) in headers)
        {
            if (!budget.TryReserve(name, values.Count))
                throw new InvalidOperationException("Response headers exceed limit.");
            var copy = new string[values.Count];
            if (!fields.TryAdd(name, copy))
                throw new InvalidOperationException("Duplicate response header name.");
            for (int i = 0; i < copy.Length; i++)
            {
                copy[i] = values[i] ?? string.Empty;
                if (!budget.TryCharge(copy[i]))
                    throw new InvalidOperationException("Response headers exceed limit.");
            }
            if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
            {
                if (!FetchServer.TryParseContentLength(copy, out long length))
                    throw new InvalidOperationException("Invalid response Content-Length.");
                if (status == 204) continue;
                if (!suppress && length != writer.Length)
                    throw new InvalidOperationException("Response Content-Length mismatch.");
                copy[0] = status == 205 ? "0" : length.ToString(CultureInfo.InvariantCulture);
            }
        }
        if (status == 204) fields.Remove("Content-Length");
        return new(1, status, fields, suppress ? [] : writer.ToArray());
    }

    public async Task FinishAsync()
    {
        // DI scope disposal is itself an OnCompleted callback. A later
        // registration may fail first, but every callback must still run.
        writer.Complete();
        List<Exception>? failures = null;
        while (completed.TryPop(out var callback))
        {
            try { await callback(); }
            catch (Exception ex) { (failures ??= []).Add(ex); }
        }
        writer.ReleaseBody();
        if (failures is not null) throw new AggregateException(failures);
    }
}
