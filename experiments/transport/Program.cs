using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using TransportCheck;

WorkerHost.Configure(builder =>
{
    BoundaryProbe.Configure(builder);
    builder.Services.AddAuthorization(options =>
        options.AddPolicy("upload", policy => policy.RequireClaim("permission", "upload")));
}, app =>
{
    BoundaryProbe.Map(app);
    Buffers.Map(app);
    app.MapPost("/deny", async (HttpContext http) =>
    {
        var auth = http.RequestServices.GetRequiredService<IAuthorizationService>();
        var result = await auth.AuthorizeAsync(http.User, "upload");
        http.Response.StatusCode = result.Succeeded ? 204 : 401;
    });
    app.MapPost("/cancel-read", async (HttpContext http) =>
    {
        using var cutoff = new CancellationTokenSource();
        var pending = http.Request.Body.ReadAsync(new byte[8], cutoff.Token);
        if (pending.IsCompleted) throw new InvalidOperationException("Expected a suspended pull.");
        var rejected = false;
        try { _ = await http.Request.Body.ReadAsync(new byte[1]); }
        catch (InvalidOperationException) { rejected = true; }
        if (!rejected) throw new InvalidOperationException("Overlapping read succeeded.");
        await Task.Delay(25);
        cutoff.Cancel();
        try { _ = await pending; }
        catch (OperationCanceledException e) when (e.CancellationToken == cutoff.Token)
        {
            http.Response.StatusCode = 408;
        }
    });
    app.MapPost("/parallel", async (HttpContext http) =>
    {
        var origin = http.RequestServices.GetRequiredService<IWorkerOrigin>();
        var operation = origin.ExchangeAsync("Concurrent", http.RequestAborted);
        await Echo(http);
        if (await operation != "Concurrent") throw new InvalidDataException();
    });
    app.MapPost("/tiny", async (HttpContext http) =>
    {
        http.Features.Get<IHttpMaxRequestBodySizeFeature>()!.MaxRequestBodySize = 4;
        _ = await http.Request.Body.ReadAsync(new byte[8], http.RequestAborted);
    });
    app.MapPost("/bytes", Echo);
    app.MapPost("/overlap", Echo);
    app.MapPost("/abort", async (HttpContext http) =>
    {
        await http.Request.Body.CopyToAsync(Stream.Null, http.RequestAborted);
        await http.Response.WriteAsync("discard");
        http.Abort();
    });
    app.MapGet("/get/{length:int}", async (HttpContext http) =>
    {
        var length = int.Parse((string)http.Request.RouteValues["length"]!);
        if (length is < 0 or > 262145) throw new ArgumentOutOfRangeException();
        var data = new byte[length];
        for (int i = 0; i < length; i++) data[i] = (byte)i;
        await Reply(http, data);
    });
});

static async Task Echo(HttpContext http)
{
    using var body = new MemoryStream();
    if (http.Request.Path == "/overlap") await Task.Yield();
    await http.Request.Body.CopyToAsync(body, http.RequestAborted);
    if (http.Request.Path == "/overlap") await Task.Delay(6, http.RequestAborted);
    await Reply(http, body.ToArray());
}

static Task Reply(HttpContext http, byte[] bytes)
{
    http.Response.ContentType = "application/octet-stream";
    http.Response.Headers["X-Probe"] = "exact";
    return http.Response.Body.WriteAsync(bytes, http.RequestAborted).AsTask();
}
