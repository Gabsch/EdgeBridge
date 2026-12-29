#nullable enable
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using EdgeBridge.AspNetCore;
using EdgeBridge.Runtime.Mono;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.HostFiltering;
using Microsoft.Extensions.DependencyInjection;

[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]

namespace EdgeBridge.Hosting;

/// <summary>Request-scoped text exchange with the Worker's ORIGIN service binding.</summary>
public interface IWorkerOrigin
{
    Task<string> ExchangeAsync(string key, CancellationToken cancellationToken, Action? onReading = null);
}

/// <summary>Registers a single ASP.NET Core application for this Mono isolate.</summary>
public static partial class WorkerHost
{
    private static readonly RequestScheduler Requests = new();
    private static Lazy<Task<FetchServer>>? host;

    // The consumer's top-level Main runs once, before JS starts the host.
    public static void Configure(Action<WebApplicationBuilder> configureBuilder, Action<WebApplication> configureApp)
    {
        ArgumentNullException.ThrowIfNull(configureBuilder);
        ArgumentNullException.ThrowIfNull(configureApp);
        if (host is not null) throw new InvalidOperationException("WorkerHost is already configured.");
        host = new(() => StartAsync(configureBuilder, configureApp));
    }

    private static Lazy<Task<FetchServer>> Host => host ??
        throw new InvalidOperationException("Call WorkerHost.Configure in the entry point.");

    [JSExport]
    public static void StartHost() => _ = Host.Value;

    [JSExport]
    public static bool HostReady()
    {
        if (!Host.IsValueCreated || !Host.Value.IsCompleted) return false;
        Host.Value.GetAwaiter().GetResult();
        return true;
    }

    [JSImport("abort", "edgebridge")]
    internal static partial void Abort(string id);

    [JSImport("hostStarted", "edgebridge")]
    internal static partial void HostStarted();

    private static async Task<FetchServer> StartAsync(Action<WebApplicationBuilder> configureBuilder,
        Action<WebApplication> configureApp)
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
        var server = new FetchServer(maxReservationBytes: 3 * 256 * 1024, onAbort: Abort);
        builder.Services.AddSingleton<IServer>(server);
        builder.Services.AddScoped<RequestOrigin>();
        builder.Services.AddScoped<IWorkerOrigin>(sp => sp.GetRequiredService<RequestOrigin>());
        configureBuilder(builder);
        // The empty builder has no default host filter. Honor an explicit
        // startup policy with the framework implementation, ahead of routing.
        var hosts = builder.Configuration["AllowedHosts"];
        if (hosts is not null)
        {
            var allowed = hosts.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (allowed.Length == 0) throw new InvalidOperationException("Empty AllowedHosts policy.");
            builder.Services.Configure<HostFilteringOptions>(options =>
            {
                options.AllowedHosts = allowed;
                options.AllowEmptyHosts = false;
            });
            builder.Services.AddSingleton<IStartupFilter>(new HostPolicy());
        }
        var app = builder.Build();
        try
        {
            app.Use((http, next) =>
            {
                http.RequestServices.GetRequiredService<RequestOrigin>().Id = http.TraceIdentifier;
                return next(http);
            });
            configureApp(app);
            await app.StartAsync();
            HostStarted();
            return server;
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    [JSExport]
    public static void Start(string id, string wire) =>
        Requests.Start(id, aborted => DispatchAsync(id, wire, aborted));

    // Mono runs these exports on a single thread. Keep an owned response
    // array until its caller takes it, or cleanup discards it on failure.
    private static Dictionary<string, byte[]?>? transfers;

    [JSExport]
    public static int BodyTransportVersion() => 2;

    [JSExport]
    public static void StartBinary(string id, string wire, byte[] body)
    {
        ArgumentNullException.ThrowIfNull(body);
        var slots = transfers ??= new(StringComparer.Ordinal);
        slots.Add(id, null);
        try { Requests.Start(id, aborted => DispatchAsync(id, wire, aborted, body)); }
        catch { slots.Remove(id); throw; }
    }

    [JSExport]
    public static byte[] TakeBody(string id)
    {
        if (transfers is null || !transfers.Remove(id, out var body) || body is null)
            throw new InvalidOperationException("No completed response for this invocation.");
        return body;
    }

    [JSExport]
    public static string? Tick(string id) => Requests.Tick(id);

    [JSExport]
    public static void Cancel(string id) => Requests.Cancel(id);

    [JSExport]
    public static void ReleaseTransfer(string id, bool retired)
    {
        transfers?.Remove(id);
        Host.Value.GetAwaiter().GetResult().ReleaseTransfer(id, retired);
    }

    [JSExport]
    public static int ActiveCount() => Requests.ActiveCount;

    private static async Task<string> DispatchAsync(string id, string wire, CancellationToken aborted, byte[]? body = null)
    {
        if (!Host.IsValueCreated || !Host.Value.IsCompletedSuccessfully)
            throw new InvalidOperationException("The ASP.NET Core host is not ready.");
        var request = JsonSerializer.Deserialize(wire, WorkerWireJson.Default.FetchRequest)
            ?? throw new JsonException("Missing HTTP request.");
        if (body is not null)
        {
            if (request.Version != 2 || request.Body is not { Length: 0 })
                throw new JsonException("Invalid binary HTTP metadata.");
            // FetchServer owns the common HTTP checks and the application contract.
            request = request with { Version = 1, Body = body };
        }
        var server = await Host.Value;
        var response = await server.DispatchForTransferAsync(id, request, aborted);
        if (body is not null)
        {
            aborted.ThrowIfCancellationRequested();
            if (transfers is null || !transfers.ContainsKey(id))
                throw new InvalidOperationException("Expired response transfer.");
            transfers[id] = response.Body;
            response = response with { Version = 2, Body = [] };
        }
        return JsonSerializer.Serialize(response, WorkerWireJson.Default.FetchReply);
    }

    [JSImport("open", "edgebridge")]
    internal static partial Task<string> Open(string requestId, string key);

    [JSImport("read", "edgebridge")]
    internal static partial Task<string> Read(string requestId);

    private sealed class HostPolicy : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.UseHostFiltering();
            next(app);
        };
    }

    private sealed partial class RequestOrigin : IWorkerOrigin
    {
        // The host initializes this scoped identity before application middleware
        // can change the diagnostic TraceIdentifier.
        public string? Id { get; set; }
        private bool busy;

        public async Task<string> ExchangeAsync(string key, CancellationToken cancellationToken,
            Action? onReading = null)
        {
            var id = Id ?? throw new InvalidOperationException("Missing Worker invocation.");
            if (busy) throw new InvalidOperationException("Only sequential origin operations are supported.");
            busy = true;
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                var status = await Open(id, key);
                await Task.Yield();
                cancellationToken.ThrowIfCancellationRequested();
                if (status != "200") throw new IOException("Unexpected origin status.");
                onReading?.Invoke();
                var body = await Read(id);
                cancellationToken.ThrowIfCancellationRequested();
                return body;
            }
            catch (JSException error)
            {
                cancellationToken.ThrowIfCancellationRequested();
                throw new IOException("Origin operation failed.", error);
            }
            finally { busy = false; }
        }
    }
}

[JsonSerializable(typeof(FetchRequest))]
[JsonSerializable(typeof(FetchReply))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class WorkerWireJson : JsonSerializerContext;
