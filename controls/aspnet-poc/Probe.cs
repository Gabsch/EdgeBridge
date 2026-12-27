using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Workers;

public static class Probe
{
    static readonly Lazy<Task<WorkerServer>> Host = new(StartAsync);

    static async Task<WorkerServer> StartAsync()
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        var server = new WorkerServer();
        builder.Services.AddRouting();
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.AddScoped<ProbeScope>();
        var app = builder.Build();
        app.Use(async (http, next) =>
        {
            var scope = http.RequestServices.GetRequiredService<ProbeScope>();
            http.Features.Set(scope); // test observation only
            http.Response.Headers["X-Probe"] = scope.Id.ToString();
            await next(http);
        });
        app.MapGet("/probe/{value}", (HttpContext http) => HandleAsync(http));
        app.MapPost("/probe", (HttpContext http) => JsonAsync(http));
        await app.StartAsync();
        return server;
    }

    static string Transform(string input) => new string(input.Reverse().ToArray()).ToUpperInvariant();

    static async Task HandleAsync(HttpContext http)
    {
        var scope = http.RequestServices.GetRequiredService<ProbeScope>();
        await Task.Yield();
        var input = (string)http.Request.RouteValues["value"]!;
        await http.Response.WriteAsync($"{RuntimeInformation.FrameworkDescription}|{RuntimeInformation.RuntimeIdentifier}|{RuntimeInformation.ProcessArchitecture}|{scope.Id}|{Transform(input)}");
    }

    static async Task JsonAsync(HttpContext http)
    {
        var input = await http.Request.ReadFromJsonAsync(ProbeJson.Default.Input);
        if (input?.Value is not { Length: > 0 and <= 64 } value || !value.All(char.IsAsciiLetterOrDigit))
        {
            http.Response.StatusCode = 400;
            return;
        }
        var scope = http.RequestServices.GetRequiredService<ProbeScope>();
        await http.Response.WriteAsJsonAsync(new Output(Transform(value), scope.Id), ProbeJson.Default.Output);
    }

    [FetchEvent]
    public static async Task<Response> FetchAsync(Request request, Env environment, Context context)
    {
        var server = await Host.Value;
        return await server.Dispatch(request);
    }
}

sealed record Input(string Value);
sealed record Output(string Result, int Scope);
[JsonSerializable(typeof(Input))]
[JsonSerializable(typeof(Output))]
sealed partial class ProbeJson : JsonSerializerContext { }

sealed class ProbeScope : IDisposable
{
    static int sequence;
    public int Id { get; } = ++sequence;
    public int Disposals { get; private set; }
    public void Dispose() => Disposals++;
}

// Intentional subset for synthetic local requests. No socket server or network listener.
sealed class WorkerServer : IServer
{
    public IFeatureCollection Features { get; } = new FeatureCollection();
    public Func<Request, Task<Response>> Dispatch { get; private set; } = null!;

    public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull
    {
        Dispatch = async request =>
        {
            var features = new FeatureCollection();
            var response = new ProbeResponse();
            using var buffer = new MemoryStream();
            var input = request.Method == "POST" ? await request.TextAsync() : "";
            using var body = new MemoryStream(Encoding.UTF8.GetBytes(input));
            var httpRequest = new HttpRequestFeature
            {
                Method = request.Method, Scheme = "https", Path = request.Path,
                RawTarget = request.Path, Protocol = "HTTP/1.1", Body = body
            };
            httpRequest.Headers.ContentLength = body.Length;
            if (request.Headers.TryGet("Content-Type", out var mediaType))
                httpRequest.Headers.ContentType = mediaType;

            features.Set<IHttpRequestFeature>(httpRequest);
            features.Set<IHttpRequestBodyDetectionFeature>(new Detection(body.Length > 0));
            features.Set<IHttpResponseFeature>(response);
            features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(buffer));
            var context = app.CreateContext(features);
            Exception? error = null;
            try
            {
                await app.ProcessRequestAsync(context);
            }
            catch (Exception ex) { error = ex; throw; }
            finally
            {
                try { await response.Finish(); }
                finally { app.DisposeContext(context, error); }
            }

            var scope = features.Get<ProbeScope>();
            if (scope?.Disposals != 1)
                throw new InvalidOperationException("Request scope was not disposed exactly once.");
            return Response.Text(Encoding.UTF8.GetString(buffer.ToArray()), response.StatusCode)
                .WithHeader("Content-Type", response.Headers.ContentType.ToString() is { Length: > 0 } content ? content : "text/plain")
                .WithHeader("X-Probe", response.Headers["X-Probe"].ToString())
                .WithHeader("X-Disposals", scope.Disposals.ToString());
        };
        return Task.CompletedTask;
    }
    public Task StopAsync(CancellationToken token) => Task.CompletedTask;
    public void Dispose() { }
    sealed record Detection(bool CanHaveBody) : IHttpRequestBodyDetectionFeature;
}

sealed class ProbeResponse : HttpResponseFeature
{
    readonly Stack<Func<Task>> callbacks = new();
    public override void OnCompleted(Func<object, Task> callback, object state) => callbacks.Push(() => callback(state));
    public async Task Finish()
    {
        while (callbacks.TryPop(out var callback)) await callback();
    }
}
