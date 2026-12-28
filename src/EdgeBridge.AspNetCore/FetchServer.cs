using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Primitives;

namespace EdgeBridge.AspNetCore;

// System.Text.Json carries bytes as base64. Cancellation stays on the invocation,
// outside this single-use message, so it can arrive after the application starts.
public sealed record FetchRequest(int Version, string Method, string Scheme, string RawTarget,
    string PathBase, string Path, string QueryString, Dictionary<string, string[]> Headers,
    byte[] Body, bool CanHaveBody);

public sealed record FetchReply(int Version, int Status, Dictionary<string, string[]> Headers, byte[] Body);

// Charge each original field line, including ": " and CRLF, before normalization.
internal struct HeaderBudget(int bytes, int fields)
{
    public bool TryReserve(string name, int count)
    {
        count = Math.Max(1, count); // An empty array still occupies a field in the envelope.
        if (count > fields || name.Length > bytes) return false;
        long cost = (4L + Encoding.UTF8.GetByteCount(name)) * count;
        if (cost > bytes) return false;
        bytes -= (int)cost;
        fields -= count;
        return true;
    }

    public bool TryCharge(string value)
    {
        if (value.Length > bytes) return false;
        bytes -= Encoding.UTF8.GetByteCount(value);
        return bytes >= 0;
    }
}

/// <summary>One buffered request and response per Fetch invocation. The host owns the listener.</summary>
public sealed class FetchServer : IServer
{
    private readonly int maxRequestBytes, maxResponseBytes, maxHeaderBytes, maxHeaderCount;
    private readonly int? maxReservationBytes;
    private readonly Action<string>? onAbort;
    private Func<string, FetchRequest, CancellationToken, ResponseBufferBudget.Lease, Task<FetchReply>>? dispatch;
    private readonly ConcurrentDictionary<string, ResponseBufferBudget.Lease> transfers = new();
    public ResponseBufferBudget ResponseBuffers { get; init; } = new();

    // Retain the original four-argument signature for existing consumers.
    public FetchServer(int maxRequestBytes, int maxResponseBytes, int maxHeaderBytes, int maxHeaderCount)
        : this(maxRequestBytes, maxResponseBytes, maxHeaderBytes, maxHeaderCount, null, null) { }

    public FetchServer(int maxRequestBytes = 65536, int maxResponseBytes = 262144,
        int maxHeaderBytes = 16384, int maxHeaderCount = 100,
        int? maxReservationBytes = null, Action<string>? onAbort = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(maxRequestBytes);
        ArgumentOutOfRangeException.ThrowIfNegative(maxResponseBytes);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxHeaderBytes);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxHeaderCount);
        if (maxReservationBytes < maxResponseBytes)
            throw new ArgumentOutOfRangeException(nameof(maxReservationBytes));
        this.maxReservationBytes = maxReservationBytes;
        this.onAbort = onAbort;
        this.maxRequestBytes = maxRequestBytes;
        this.maxResponseBytes = maxResponseBytes;
        this.maxHeaderBytes = maxHeaderBytes;
        this.maxHeaderCount = maxHeaderCount;
    }

    public IFeatureCollection Features { get; } = new FeatureCollection();

    public async Task<FetchReply> DispatchAsync(string id, FetchRequest request, CancellationToken aborted)
    {
        using var lease = new ResponseBufferBudget.Lease(ResponseBuffers, false);
        return await InvokeAsync(id, request, aborted, lease);
    }

    /// <summary>The adapter must call ReleaseTransfer after encoding the reply or abandoning the invocation.</summary>
    public Task<FetchReply> DispatchForTransferAsync(string id, FetchRequest request, CancellationToken aborted)
    {
        var lease = new ResponseBufferBudget.Lease(ResponseBuffers, true);
        if (!transfers.TryAdd(id, lease)) throw new InvalidOperationException("Duplicate transfer.");
        return InvokeAsync(id, request, aborted, lease);
    }

    public void ReleaseTransfer(string id, bool retired = false)
    {
        if (!transfers.TryRemove(id, out var lease)) return;
        if (retired) lease.Retire();
        else lease.Dispose();
    }

    private async Task<FetchReply> InvokeAsync(string id, FetchRequest request, CancellationToken aborted,
        ResponseBufferBudget.Lease lease)
    {
        try
        {
            var run = dispatch ?? throw new InvalidOperationException("The server is not running.");
            return await run(id, request, aborted, lease);
        }
        catch (ResponseBufferBudget.CapacityException) when (lease.Denied)
        {
            return new(1, 503, new(), []);
        }
    }

    public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull
    {
        token.ThrowIfCancellationRequested();
        dispatch = (id, request, aborted, lease) => ProcessAsync(app, id, request, aborted, lease);
        return Task.CompletedTask;
    }

    internal static bool TryParseContentLength(string[] values, out long length)
    {
        length = 0;
        // Even NumberStyles.None allows trailing NUL characters.
        return values is [string text] && !text.Contains('\0') &&
            long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out length);
    }

    private async Task<FetchReply> ProcessAsync<T>(IHttpApplication<T> app,
        string id, FetchRequest request, CancellationToken aborted, ResponseBufferBudget.Lease lease) where T : notnull
    {
        aborted.ThrowIfCancellationRequested();
        if (request.Version != 1) throw new NotSupportedException("Expected Fetch request version 1.");
        if (request.Body.Length > maxRequestBytes) return new(1, 413, new(), []);
        if (request.Headers.Count > maxHeaderCount) return new(1, 431, new(), []);

        var budget = new HeaderBudget(maxHeaderBytes, maxHeaderCount);
        var headers = new HeaderDictionary();
        long? declared = null;
        foreach (var (name, values) in request.Headers)
        {
            if (values is null) return new(1, 400, new(), []);
            if (!budget.TryReserve(name, values.Length)) return new(1, 431, new(), []);
            foreach (var value in values)
            {
                if (value is null) return new(1, 400, new(), []);
                if (!budget.TryCharge(value)) return new(1, 431, new(), []);
            }
            StringValues field = values;
            if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
            {
                if (!TryParseContentLength(values, out long length)) return new(1, 400, new(), []);
                declared = length;
                field = length.ToString(CultureInfo.InvariantCulture);
            }
            if (!headers.TryAdd(name, field)) return new(1, 400, new(), []);
        }
        if (declared > maxRequestBytes) return new(1, 413, new(), []);
        if ((declared.HasValue && declared != request.Body.Length) ||
            (!request.CanHaveBody && request.Body.Length > 0)) return new(1, 400, new(), []);

        using var buffer = new RequestBody(request.Body, maxRequestBytes);
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(aborted);
        var requestLifetime = new RequestLifetime(lifetime, id, onAbort);
        var response = new BufferedResponse(lease, maxResponseBytes, maxReservationBytes);
        var features = new FeatureCollection();
        features.Set<IHttpRequestFeature>(new HttpRequestFeature
        {
            Method = request.Method, Scheme = request.Scheme, Protocol = "HTTP/1.1",
            RawTarget = request.RawTarget, PathBase = request.PathBase, Path = request.Path,
            QueryString = request.QueryString, Headers = headers, Body = buffer
        });
        features.Set<IHttpRequestBodyDetectionFeature>(new BodyDetection(request.CanHaveBody));
        features.Set<IHttpMaxRequestBodySizeFeature>(buffer);
        features.Set<IHttpResponseFeature>(response);
        features.Set<IHttpResponseBodyFeature>(response);
        features.Set<IHttpRequestLifetimeFeature>(requestLifetime);
        features.Set<IHttpRequestIdentifierFeature>(new HttpRequestIdentifierFeature { TraceIdentifier = id });

        var context = app.CreateContext(features);
        FetchReply? reply = null;
        Exception? error = null;
        try
        {
            await app.ProcessRequestAsync(context);
            if (!requestLifetime.Aborted) await response.CompleteAsync();
            if (!requestLifetime.Aborted)
            {
                reply = response.Snapshot(HttpMethods.IsHead(request.Method), new HeaderBudget(maxHeaderBytes, maxHeaderCount));
            }
        }
        catch (OperationCanceledException ex) when (requestLifetime.Aborted)
        {
            error = ex;
        }
        catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge && !response.HasStarted)
        {
            // A raw body read can propagate the rejection past endpoint binding.
            error = ex;
            reply = new(1, ex.StatusCode, new(), []);
        }
        catch (Exception ex)
        {
            error = ex;
            throw;
        }
        finally
        {
            try { await response.FinishAsync(); }
            catch (Exception completionError)
            {
                if (error is null)
                {
                    error = completionError;
                    throw;
                }
                error = new AggregateException(error, completionError);
                throw error;
            }
            finally { app.DisposeContext(context, error); }
        }
        // OnCompleted can still abort a fully buffered reply. Never release its
        // headers or bytes, even if the application replaced RequestAborted.
        return requestLifetime.Aborted ? new(1, 499, new(), []) : reply!;
    }

    public Task StopAsync(CancellationToken token)
    {
        dispatch = null;
        return Task.CompletedTask;
    }

    public void Dispose() => dispatch = null;

    private sealed class BodyDetection(bool canHaveBody) : IHttpRequestBodyDetectionFeature
    {
        public bool CanHaveBody => canHaveBody;
    }

    private sealed class RequestLifetime(CancellationTokenSource lifetime, string id, Action<string>? notify) : IHttpRequestLifetimeFeature
    {
        public CancellationToken RequestAborted { get; set; } = lifetime.Token;
        private int aborted;
        public bool Aborted => Volatile.Read(ref aborted) != 0;
        public void Abort()
        {
            if (Interlocked.Exchange(ref aborted, 1) != 0) return;
            try { notify?.Invoke(id); }
            finally { lifetime.Cancel(); }
        }
    }
}
