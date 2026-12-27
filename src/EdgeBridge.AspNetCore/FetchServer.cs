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

/// <summary>One buffered request and response per Fetch invocation. The host owns the listener.</summary>
public sealed class FetchServer : IServer
{
    private readonly int maxRequestBytes, maxResponseBytes, maxHeaderBytes, maxHeaderCount;
    private Func<string, FetchRequest, CancellationToken, Task<FetchReply>>? dispatch;

    public FetchServer(int maxRequestBytes = 65536, int maxResponseBytes = 262144,
        int maxHeaderBytes = 16384, int maxHeaderCount = 100)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(maxRequestBytes);
        ArgumentOutOfRangeException.ThrowIfNegative(maxResponseBytes);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxHeaderBytes);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxHeaderCount);
        this.maxRequestBytes = maxRequestBytes;
        this.maxResponseBytes = maxResponseBytes;
        this.maxHeaderBytes = maxHeaderBytes;
        this.maxHeaderCount = maxHeaderCount;
    }

    public IFeatureCollection Features { get; } = new FeatureCollection();

    public Task<FetchReply> DispatchAsync(string id, FetchRequest request, CancellationToken aborted) =>
        (dispatch ?? throw new InvalidOperationException("The server is not running."))(id, request, aborted);

    public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull
    {
        token.ThrowIfCancellationRequested();
        dispatch = (id, request, aborted) => ProcessAsync(app, id, request, aborted);
        return Task.CompletedTask;
    }

    private bool ExceedsHeaderLimit(IHeaderDictionary headers)
    {
        long bytes = 0;
        int count = 0;
        foreach (var (name, values) in headers)
        {
            foreach (var value in values)
            {
                bytes += 4L + Encoding.UTF8.GetByteCount(name) + Encoding.UTF8.GetByteCount(value ?? "");
                if (++count > maxHeaderCount || bytes > maxHeaderBytes) return true;
            }
        }
        return false;
    }

    private async Task<FetchReply> ProcessAsync<T>(IHttpApplication<T> app,
        string id, FetchRequest request, CancellationToken aborted) where T : notnull
    {
        aborted.ThrowIfCancellationRequested();
        if (request.Version != 1) throw new NotSupportedException("Expected Fetch request version 1.");
        if (request.Body.Length > maxRequestBytes) return new(1, 413, new(), []);
        if (request.Headers.Count > maxHeaderCount) return new(1, 431, new(), []);

        var headers = new HeaderDictionary();
        foreach (var (name, values) in request.Headers)
        {
            if (!headers.TryAdd(name, new StringValues(values))) return new(1, 400, new(), []);
        }
        if (ExceedsHeaderLimit(headers)) return new(1, 431, new(), []);
        if (headers.ContentLength > maxRequestBytes) return new(1, 413, new(), []);
        if ((headers.ContainsKey("Content-Length") && headers.ContentLength != request.Body.Length) ||
            (!request.CanHaveBody && request.Body.Length > 0)) return new(1, 400, new(), []);

        using var buffer = new MemoryStream(request.Body, writable: false);
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(aborted);
        var response = new BufferedResponse(maxResponseBytes);
        var features = new FeatureCollection();
        features.Set<IHttpRequestFeature>(new HttpRequestFeature
        {
            Method = request.Method, Scheme = request.Scheme, Protocol = "HTTP/1.1",
            RawTarget = request.RawTarget, PathBase = request.PathBase, Path = request.Path,
            QueryString = request.QueryString, Headers = headers, Body = buffer
        });
        features.Set<IHttpRequestBodyDetectionFeature>(new BodyDetection(request.CanHaveBody));
        features.Set<IHttpResponseFeature>(response);
        features.Set<IHttpResponseBodyFeature>(response);
        features.Set<IHttpRequestLifetimeFeature>(new RequestLifetime(lifetime));
        features.Set<IHttpRequestIdentifierFeature>(new HttpRequestIdentifierFeature { TraceIdentifier = id });

        var context = app.CreateContext(features);
        Exception? error = null;
        try
        {
            await app.ProcessRequestAsync(context);
            await response.CompleteAsync();
            if (ExceedsHeaderLimit(response.Headers)) throw new InvalidOperationException("Response headers exceed limit.");
            return response.Snapshot(HttpMethods.IsHead(request.Method));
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

    private sealed class RequestLifetime(CancellationTokenSource lifetime) : IHttpRequestLifetimeFeature
    {
        public CancellationToken RequestAborted { get; set; } = lifetime.Token;
        public void Abort() => lifetime.Cancel();
    }
}
