using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace TransportCheck;

public static class BoundaryProbe
{
    public static void Configure(WebApplicationBuilder builder) => builder.Services.AddHelloApi();

    public static void Map(WebApplication app)
    {
        app.MapGet("/last", () => Results.Text("healthy"));
        app.MapGet("/prime/{ms:int}", (int ms) =>
        {
            using var source = new CancellationTokenSource(ms);
            return Results.Text("primed");
        });
        app.MapGet("/delay/{ms:int}", async (int ms, HttpContext http) =>
        {
            await Task.Delay(ms, http.RequestAborted);
            return Results.Text("waited");
        });
        app.MapGet("/cancel/{ms:int}", async (int ms, HttpContext http) =>
        {
            using var source = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
            source.CancelAfter(ms);
            try { await Task.Delay(Timeout.InfiniteTimeSpan, source.Token); }
            catch (OperationCanceledException)
            {
                return Results.Text(http.RequestAborted.IsCancellationRequested ? "host" : "managed");
            }
            return Results.Text("unexpected");
        });
    }
}
