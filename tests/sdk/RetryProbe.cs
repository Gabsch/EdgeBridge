using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

// The test origin calls /signal only when its byte stream is pulled.
var signal = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
WorkerHost.Configure(builder => builder.Services.AddRouting(), app =>
{
    app.MapGet("/signal", (HttpContext http) =>
    {
        signal.SetResult();
        http.Response.StatusCode = 204;
        return Task.CompletedTask;
    });
    app.MapGet("/abort-read", async (HttpContext http) =>
    {
        var origin = http.RequestServices.GetRequiredService<IWorkerOrigin>();
        var read = origin.ExchangeAsync("Blocked", http.RequestAborted);
        await signal.Task.WaitAsync(http.RequestAborted);
        http.Abort();
        await read;
    });
    app.MapGet("/retry", async (HttpContext http) =>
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
    });
});

internal sealed class FailedCallback : Exception;
