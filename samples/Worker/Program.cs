using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using EdgeBridge.AspNetCore;
using EdgeBridge.Samples;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.Extensions.DependencyInjection;

[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]

public static partial class SampleWorker
{
    private static readonly Lazy<Task<FetchServer>> Host = new(StartAsync);

    public static void Main() { }

    private static async Task<FetchServer> StartAsync()
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        var server = new FetchServer();
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.AddSampleApi();
        var app = builder.Build();
        app.MapSampleApi();
        await app.StartAsync();
        return server;
    }

    [JSExport]
    public static async Task<string> Dispatch(string method, string path)
    {
        var server = await Host.Value;
        var response = await server.DispatchAsync(method, path);
        return JsonSerializer.Serialize(response, WireJson.Default.FetchReply);
    }
}

[JsonSerializable(typeof(FetchReply))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class WireJson : JsonSerializerContext;
