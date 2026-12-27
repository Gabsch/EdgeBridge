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

    public BufferedResponse(int maxBytes)
    {
        writer = new BufferedWriter(maxBytes, StartAsync);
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

    public FetchReply Snapshot(bool head)
    {
        var suppress = head || status is 204 or 205 or 304;
        if (!suppress && headers.ContentLength is long length && length != writer.Length)
            throw new InvalidOperationException("Response Content-Length mismatch.");
        var fields = headers.ToDictionary(pair => pair.Key,
            pair => pair.Value.Select(value => value ?? string.Empty).ToArray());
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
        if (failures is not null) throw new AggregateException(failures);
    }
}
