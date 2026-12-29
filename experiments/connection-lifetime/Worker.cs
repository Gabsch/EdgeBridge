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
    [JSImport("globalThis.observeHubCleanup")]
    internal static partial void Record(int disconnected, int disposed);
}
