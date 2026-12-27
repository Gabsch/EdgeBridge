using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

public static partial class Probe
{
    private static readonly Lazy<Task<FetchServer>> Host = new(StartAsync);

    private static async Task<FetchServer> StartAsync()
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        var server = new FetchServer();
        builder.Services.AddRouting();
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.AddScoped<RequestScope>();
        var app = builder.Build();
        app.Use(async (http, next) =>
        {
            var scope = http.RequestServices.GetRequiredService<RequestScope>();
            http.Features.Get<Observation>()!.Scope = scope;
            http.Response.Headers["X-Probe-Scope"] = scope.Id.ToString();
            await next(http);
        });
        app.MapGet("/api/probe/{value}", (HttpContext http) => RespondAsync(http));
        await app.StartAsync();
        return server;
    }

    private static async Task RespondAsync(HttpContext http)
    {
        var input = (string)http.Request.RouteValues["value"]!;
        var scope = http.RequestServices.GetRequiredService<RequestScope>();
        var value = await TransformAsync(input);
        var body = new Reply(input, value.Split('|')[1], scope.Id);
        http.Response.ContentType = "application/json";
        await http.Response.WriteAsync(JsonSerializer.Serialize(body, ProbeJson.Default.Reply));
    }

    [JSExport]
    public static async Task<string> Dispatch(string method,string path)
    {
        var server = await Host.Value;
        return await server.Handle(method,path);
    }
}

internal sealed record Reply(string Input, string Output, int Scope);
[JsonSerializable(typeof(Reply))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class ProbeJson : JsonSerializerContext { }

internal sealed class RequestScope : IDisposable
{
    private static int sequence;
    public int Id { get; } = ++sequence;
    public int Disposals { get; private set; }
    public void Dispose() => Disposals++;
}
internal sealed class Observation
{
    public RequestScope? Scope { get; set; }
}

// The probe supports a small, fixed GET surface and a memory-buffered response.
// Dispatch returns status, middleware scope, disposal count and JSON body.
internal sealed class FetchServer : IServer
{
    public IFeatureCollection Features { get; } = new FeatureCollection();
    public Func<string,string,Task<string>> Handle { get; private set; } = null!;

    public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull
    {
        Handle = async (method,path) =>
        {
            var features = new FeatureCollection();
            var observation = new Observation();
            var response = new BufferedResponse();
            using var buffer = new MemoryStream();
            var body = new StreamResponseBodyFeature(buffer);
            features.Set(observation);
            features.Set<IHttpRequestFeature>(new HttpRequestFeature {
                Method=method, Path=path, RawTarget=path, Scheme="https", Protocol="HTTP/1.1", Body=Stream.Null
            });
            features.Set<IHttpResponseFeature>(response);
            features.Set<IHttpResponseBodyFeature>(body);
            var context = app.CreateContext(features);
            Exception? failure = null;
            try
            {
                await app.ProcessRequestAsync(context);
                await body.CompleteAsync();
            }
            catch (Exception ex) { failure = ex; throw; }
            finally
            {
                try { await response.Finish(); }
                finally { app.DisposeContext(context, failure); }
            }
            return $"{response.StatusCode}|{response.Headers["X-Probe-Scope"]}|{observation.Scope?.Disposals}|{Encoding.UTF8.GetString(buffer.ToArray())}";
        };
        return Task.CompletedTask;
    }
    public Task StopAsync(CancellationToken token) => Task.CompletedTask;
    public void Dispose() { }
}

internal sealed class BufferedResponse : HttpResponseFeature
{
    private readonly Stack<Func<Task>> callbacks = new();
    public override void OnCompleted(Func<object, Task> callback, object state)
        => callbacks.Push(() => callback(state));
    public async Task Finish()
    {
        while (callbacks.TryPop(out var callback)) await callback();
    }
}
