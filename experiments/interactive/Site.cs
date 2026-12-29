using System.Runtime.InteropServices;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Server.Circuits;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.Extensions.DependencyInjection;

namespace RazorProbe;

public sealed class Stamp
{
    [PersistentState] public int Calls { get; set; }
    public Guid Id { get; } = Guid.NewGuid();
}

public sealed class Observe : CircuitHandler
{
    internal static int Opened, Closed, Clicks;
    public override Task OnCircuitOpenedAsync(Circuit circuit, CancellationToken token)
    {
        Interlocked.Increment(ref Opened);
        return Task.CompletedTask;
    }
    public override Task OnCircuitClosedAsync(Circuit circuit, CancellationToken token)
    {
        Interlocked.Increment(ref Closed);
        return Task.CompletedTask;
    }
}

public static class Site
{
    private static readonly Guid Host = Guid.NewGuid();
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Services.AddRouting();
        builder.Services.AddScoped<Stamp>();
        builder.Services.AddScoped<CircuitHandler, Observe>();
        builder.Services.AddRazorComponents().RegisterPersistentService<Stamp>(RenderMode.InteractiveServer)
            .AddInteractiveServerComponents(options =>
            {
                options.DisconnectedCircuitRetentionPeriod = TimeSpan.FromSeconds(2);
                options.DisconnectedCircuitMaxRetained = 4;
                options.PersistedCircuitInMemoryMaxRetained = 4;
                options.PersistedCircuitInMemoryRetentionPeriod = TimeSpan.FromMinutes(1);
            });
    }
    public static void Map(WebApplication app)
    {
        // Negative control. Only report the specific framework failure.
        app.Use(async (http, next) =>
        {
            try { await next(http); }
            catch (InvalidOperationException ex) when (!http.Response.HasStarted &&
                ex.Message.Contains("JsonSerializerIsReflectionDisabled", StringComparison.Ordinal) &&
                ex.StackTrace?.Contains("ServerComponentSerializer", StringComparison.Ordinal) == true)
            {
                http.Response.Clear();
                http.Response.StatusCode = 500;
                await http.Response.WriteAsync("server-marker-reflection-disabled");
            }
        });
        app.UseAntiforgery();
        app.MapGet("/socket", (HttpContext http) => Results.Text(http.WebSockets.IsWebSocketRequest ? "upgrade" : "http"));
        app.MapGet("/counts", () => Results.Text(
            $"{RuntimeInformation.ProcessArchitecture},{Host},{Observe.Opened},{Observe.Closed},{Observe.Clicks}"));
        IEndpointConventionBuilder endpoints = app.MapRazorComponents<Root>().AddInteractiveServerRenderMode();
        endpoints.Add(builder =>
        {
            foreach (var options in builder.Metadata.OfType<HttpConnectionDispatcherOptions>())
            {
                options.Transports = HttpTransportType.LongPolling;
                options.LongPolling.PollTimeout = TimeSpan.FromSeconds(2);
            }
        });
    }
}
