using System.Runtime.InteropServices.JavaScript;
using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.AspNetCore.Components.Server.Circuits;
using RazorProbe;
using TicketCheck;

// Loopback only. No listener or production SDK modification. Keep the existing FetchServer
// in charge of request validation, byte accounting, deadlines, cancellation and completion.
try
{
    WorkerHost.Configure(builder =>
    {
        builder.Services.AddSingleton<Partitions>();
        builder.Services.AddHostedService(sp => sp.GetRequiredService<Partitions>());
    }, app => app.Run(app.Services.GetRequiredService<Partitions>().RunAsync));
}
catch (InvalidOperationException ex) when (ex.Message == "WorkerHost is already configured.")
{
    // Exact control for attempts to create a second runtime via createWorker().
    Diagnosis.Duplicate();
    throw;
}

internal static partial class Diagnosis
{
    [JSImport("globalThis.duplicateHost")]
    internal static partial void Duplicate();
}

internal sealed class Counters : CircuitHandler
{
    public readonly Guid Id = Guid.NewGuid();
    public int Opened, Closed, Entered, Exited;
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

internal sealed class Scope : IDisposable
{
    private readonly Counters counters;
    public readonly Guid Id = Guid.NewGuid();
    public Scope(Counters counters)
    {
        this.counters = counters;
        Interlocked.Increment(ref counters.Entered);
    }
    public void Dispose() => Interlocked.Increment(ref counters.Exited);
}

// Two fixed applications, bounded independently of request or circuit count.
// Static fields are still shared. Only services in the child containers are partitioned.
internal sealed class Partitions : IHostedService
{
    private readonly Dictionary<string, (WebApplication App, InProcessServer Server)> sites = new();

    public async Task StartAsync(CancellationToken token)
    {
        try
        {
            foreach (var slot in new[] { "east", "west" })
            {
                var server = new InProcessServer();
                var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = "/" });
                builder.Services.AddSingleton<IServer>(server);
                Ring.Install(builder.Services, new WorkerCipher());
                builder.Services.AddDataProtection().SetApplicationName("affinity/" + slot);
                Site.Configure(builder);
                builder.Services.AddSingleton(typeof(HubConnectionHandler<>), typeof(HubCheck.ConnectionOwner<>));
                builder.Services.AddSingleton<Counters>();
                builder.Services.AddSingleton<CircuitHandler>(sp => sp.GetRequiredService<Counters>());
                builder.Services.AddScoped<Scope>();
                var app = builder.Build();
                sites.Add(slot, (app, server));
                app.Use(async (http, next) =>
                {
                    var counts = http.RequestServices.GetRequiredService<Counters>();
                    var scope = http.RequestServices.GetRequiredService<Scope>();
                    http.Response.Headers["x-app"] = counts.Id.ToString();
                    http.Response.Headers["x-scope"] = scope.Id.ToString();
                    http.Response.Headers["x-lifecycle"] = $"{counts.Opened},{counts.Closed},{counts.Entered},{counts.Exited}";
                    await next(http);
                });
                Site.Map(app);
                await app.StartAsync(token);
            }
        }
        catch
        {
            await StopAsync(CancellationToken.None);
            throw;
        }
    }

    public Task RunAsync(HttpContext outer)
    {
        var headers = outer.Request.Headers;
        if (!headers.TryGetValue("x-fixture-slot", out var value) || value.Count != 1 ||
            value[0] is not string slot || !sites.TryGetValue(slot, out var selected))
        {
            outer.Response.StatusCode = 403;
            return Task.CompletedTask;
        }
        headers.Remove("x-fixture-slot");
        return selected.Server.Forward(outer);
    }

    public async Task StopAsync(CancellationToken token)
    {
        foreach (var (app, _) in sites.Values)
        {
            try { await app.StopAsync(token); }
            finally { await app.DisposeAsync(); }
        }
        sites.Clear();
    }
}

internal sealed class InProcessServer : IServer
{
    public IFeatureCollection Features { get; } = new FeatureCollection();
    private RequestDelegate? forward;
    public Task Forward(HttpContext outer) => forward!(outer);

    public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull
    {
        token.ThrowIfCancellationRequested();
        forward = async outer =>
        {
            // Share only the seven original FetchServer transport features. A new
            // IServiceProvidersFeature and context must come from the selected app.
            var features = new FeatureCollection();
            void Carry<F>() where F : class => features.Set(outer.Features.GetRequiredFeature<F>());
            Carry<IHttpRequestFeature>();
            Carry<IHttpRequestBodyDetectionFeature>();
            Carry<IHttpMaxRequestBodySizeFeature>();
            Carry<IHttpResponseFeature>();
            Carry<IHttpResponseBodyFeature>();
            Carry<IHttpRequestLifetimeFeature>();
            Carry<IHttpRequestIdentifierFeature>();
            var context = app.CreateContext(features);
            Exception? error = null;
            // Completion callbacks run in reverse order. Release this context after
            // the child application's own request-scope callbacks have finished.
            outer.Response.OnCompleted(() =>
            {
                app.DisposeContext(context, error);
                return Task.CompletedTask;
            });
            try { await app.ProcessRequestAsync(context); }
            catch (Exception ex) { error = ex; throw; }
        };
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken token) { Dispose(); return Task.CompletedTask; }
    public void Dispose() => forward = null;
}
