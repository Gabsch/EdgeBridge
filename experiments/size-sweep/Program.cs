using System.Buffers.Binary;
using EdgeBridge.AspNetCore;
using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using TransportCheck;

WorkerHost.Configure(builder =>
{
    builder.Configuration["AllowedHosts"] = "sample.invalid";
    builder.Services.AddHelloApi();
}, app =>
{
    var budget = ((FetchServer)app.Services.GetRequiredService<IServer>()).ResponseBuffers;
    var document = new byte[262144];
    for (int i = 0; i < document.Length; i++) document[i] = (byte)i;

    app.MapGet("/get/{length:int}", (HttpContext http) =>
    {
        int length = int.Parse((string)http.Request.RouteValues["length"]!);
        return Reply(http, document.AsMemory(0, length));
    });

    app.MapPost("/echo", async (HttpContext http) =>
    {
        if (http.Request.ContentLength is not long length || length < 0 || length > 65536)
            throw new InvalidDataException();
        var body = new byte[(int)length];
        await http.Request.Body.ReadExactlyAsync(body, http.RequestAborted);
        await Reply(http, body);
    });

    // Fixed-size counters outside the timed interval. No changes to SDK assemblies.
    app.MapGet("/stats", (HttpContext http) =>
    {
        var data = new byte[32];
        BinaryPrimitives.WriteInt64LittleEndian(data, GC.GetTotalAllocatedBytes(true));
        BinaryPrimitives.WriteInt64LittleEndian(data.AsSpan(8), GC.CollectionCount(2));
        BinaryPrimitives.WriteInt64LittleEndian(data.AsSpan(16), budget.Live);
        BinaryPrimitives.WriteInt64LittleEndian(data.AsSpan(24), budget.Abandoned);
        return Reply(http, data);
    });
});

static Task Reply(HttpContext http, ReadOnlyMemory<byte> bytes)
{
    http.Response.ContentType = "application/octet-stream";
    http.Response.Headers["X-Probe"] = "exact";
    return http.Response.Body.WriteAsync(bytes, http.RequestAborted).AsTask();
}
