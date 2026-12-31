using EdgeBridge.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

WorkerHost.Configure(builder =>
{
    builder.Services.AddRouting();
    builder.Services.AddEdgeBridgeHttpClient("exports", new Uri("https://synthetic.invalid/"));
}, Export.Map);

static class Export
{
    internal static void Map(WebApplication app)
    {
        app.MapGet("/id", () => Results.Text(typeof(Export).Module.ModuleVersionId.ToString()));
        app.MapGet("/export/{item}", Download);
    }

    private static async Task Download(HttpContext context)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers.CacheControl = "private, no-store";
        if (request.Headers["X-Fixture-Approval"].ToString() != "allow")
        {
            response.StatusCode = 403;
            return;
        }
        // A fixed synthetic object. This option is only for content the application may forward unchanged.
        if (request.RouteValues["item"]?.ToString() != "v7")
        {
            response.StatusCode = 404;
            return;
        }
        if (request.Headers.ContainsKey("Range"))
        {
            response.StatusCode = 416;
            return;
        }
        if (request.Headers["X-Local-Policy"].ToString() == "opaque")
        {
            response.StatusCode = 204;
            response.Headers["X-Local-Object"] = "v7";
            return;
        }
        var token = context.RequestAborted;
        var bytes = GC.GetAllocatedBytesForCurrentThread();
        var clientFactory = context.RequestServices.GetRequiredService<IHttpClientFactory>();
        using var client = clientFactory.CreateClient("exports");
        const int length = 262144;
        byte[] body;
        try
        {
            using var upstream = await client.GetAsync("v7", HttpCompletionOption.ResponseHeadersRead, token);
            if ((int)upstream.StatusCode != 200 || upstream.Content.Headers.ContentLength != length ||
                !upstream.Headers.TryGetValues("X-Object", out var tags) || tags.Single() != "v7" ||
                upstream.Content.Headers.ContentEncoding.Count != 0)
            {
                response.StatusCode = 502;
                return;
            }
            using var stream = await upstream.Content.ReadAsStreamAsync(token);
            body = new byte[length];
            for (var offset = 0; offset < length;)
            {
                var n = await stream.ReadAsync(body.AsMemory(offset, Math.Min(4096, length-offset)), token);
                if (n <= 0) throw new IOException("Short export");
                offset += n;
            }
            if (await stream.ReadAsync(new byte[1].AsMemory(), token) != 0) throw new IOException("Long export");
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException)
        {
            response.StatusCode = 502;
            return;
        }
        response.Headers["X-Local-Delta"] = (GC.GetAllocatedBytesForCurrentThread() - bytes).ToString();
        response.ContentType = "application/octet-stream";
        response.ContentLength = length;
        await response.Body.WriteAsync(body, token);
    }
}
