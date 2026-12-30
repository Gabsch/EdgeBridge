using System.Runtime.InteropServices.JavaScript;
using EdgeBridge.Hosting;
using HubCheck;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;

WorkerHost.Configure(builder =>
{
    Hubs.Snapshot = Witness.Record;
    Hubs.Configure(builder);
    builder.Services.AddScoped<IExchange, WorkerExchange>();
#if EXPIRY_CHECK
    if (!Expiry.ConfigureWorker(Witness.Profile(), Witness.Metrics)) return;
#endif
    builder.Services.AddSingleton(typeof(HubConnectionHandler<>), typeof(ConnectionOwner<>));
}, Hubs.Map);

internal sealed class WorkerExchange(IWorkerOrigin origin) : IExchange
{
    public async Task<string> Read(CancellationToken token)
    {
        try { return await origin.ExchangeAsync("scope", token); }
        catch (InvalidOperationException ex) when (ex.Message == "Missing Worker invocation.")
        {
            return "owner-missing";
        }
        catch (IOException ex) when (ex.InnerException is JSException cause &&
            cause.Message.Contains("Inactive invocation", StringComparison.Ordinal))
        {
            return "owner-retired";
        }
    }
}

internal static partial class Witness
{
#if EXPIRY_CHECK
    [JSImport("globalThis.hubProfile")]
    internal static partial string Profile();
    [JSImport("globalThis.observeHubMetrics")]
    internal static partial void Metrics(int starts, int stops);
#endif
    [JSImport("globalThis.observeHubCleanup")]
    internal static partial void Record(int disconnected, int disposed);
}
