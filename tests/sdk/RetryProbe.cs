using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

WorkerHost.Configure(
    builder => builder.Services.AddRouting(),
    app => app.MapGet("/retry", async (HttpContext http) =>
    {
        var origin = http.RequestServices.GetRequiredService<IWorkerOrigin>();
        try
        {
            await origin.ExchangeAsync("Abandon", http.RequestAborted, () => throw new FailedCallback());
            throw new InvalidOperationException("The read callback did not run.");
        }
        catch (FailedCallback)
        {
            var result = await origin.ExchangeAsync("Retry", http.RequestAborted);
            await http.Response.WriteAsync(result, http.RequestAborted);
        }
    }));

internal sealed class FailedCallback : Exception;
