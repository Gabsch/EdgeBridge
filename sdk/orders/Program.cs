using EdgeBridge.Hosting;
using EdgeBridge.Samples;
using Microsoft.Extensions.DependencyInjection;

WorkerHost.Configure(
    builder =>
    {
        builder.Services.AddSampleApi();
        builder.Services.AddScoped<ISampleIo, InventoryTransport>();
    },
    app => app.MapSampleApi());

internal sealed class InventoryTransport(IWorkerOrigin origin) : ISampleIo
{
    public Task<string> ExchangeAsync(string value, CancellationToken aborted, Action? onReading = null)
        => origin.ExchangeAsync(value, aborted, onReading);
}
