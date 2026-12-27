using System.Text;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace EdgeBridge.AspNetCore;

public sealed record FetchReply(int Status, Dictionary<string, string[]> Headers, string Body);

/// <summary>
/// Experimental in-memory server for the bodyless requests and UTF-8 responses
/// in the compatibility sample. The host owns the listener and request dispatch.
/// </summary>
public sealed class FetchServer : IServer
{
    private Func<string, string, string, CancellationToken, Task<FetchReply>>? dispatch;

    public IFeatureCollection Features { get; } = new FeatureCollection();

    public Task<FetchReply> DispatchAsync(string id, string method, string path, CancellationToken aborted) =>
        (dispatch ?? throw new InvalidOperationException("The server is not running."))(id, method, path, aborted);

    public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull
    {
        token.ThrowIfCancellationRequested();
        dispatch = (id, method, path, aborted) => ProcessAsync(app, id, method, path, aborted);
        return Task.CompletedTask;
    }

    private static async Task<FetchReply> ProcessAsync<T>(IHttpApplication<T> app,
        string id, string method, string path, CancellationToken aborted) where T : notnull
    {
        using var buffer = new MemoryStream();
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(aborted);
        var response = new BufferedResponse();
        var body = new StreamResponseBodyFeature(buffer);
        var features = new FeatureCollection();
        features.Set<IHttpRequestFeature>(new HttpRequestFeature
        {
            Method = method, Path = path, RawTarget = path, Scheme = "https",
            Protocol = "HTTP/1.1", Body = Stream.Null
        });
        features.Set<IHttpResponseFeature>(response);
        features.Set<IHttpResponseBodyFeature>(body);
        features.Set<IHttpRequestLifetimeFeature>(new RequestLifetime(lifetime));
        features.Set<IHttpRequestIdentifierFeature>(new HttpRequestIdentifierFeature { TraceIdentifier = id });

        var context = app.CreateContext(features);
        Exception? error = null;
        try
        {
            await app.ProcessRequestAsync(context);
            await body.CompleteAsync();
            var headers = response.Headers.ToDictionary(
                header => header.Key,
                header => header.Value.Select(value => value ?? string.Empty).ToArray());
            return new FetchReply(response.StatusCode, headers, Encoding.UTF8.GetString(buffer.ToArray()));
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

    private sealed class RequestLifetime(CancellationTokenSource lifetime) : IHttpRequestLifetimeFeature
    {
        public CancellationToken RequestAborted { get; set; } = lifetime.Token;
        public void Abort() => lifetime.Cancel();
    }

    private sealed class BufferedResponse : HttpResponseFeature
    {
        private readonly Stack<Func<Task>> callbacks = new();

        public override void OnCompleted(Func<object, Task> callback, object state) =>
            callbacks.Push(() => callback(state));

        public async Task FinishAsync()
        {
            // DI scope disposal is itself an OnCompleted callback. A later
            // registration may fail first, but every callback must still run.
            List<Exception>? failures = null;
            while (callbacks.TryPop(out var callback))
            {
                try { await callback(); }
                catch (Exception ex) { (failures ??= []).Add(ex); }
            }
            if (failures is not null) throw new AggregateException(failures);
        }
    }
}
