using System.IO.Compression;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

// Extend the generated application without touching its JSON metadata.
public static class BoundaryProbe
{
    public static void Configure(WebApplicationBuilder builder)
    {
        builder.Configuration["AllowedHosts"] = "sample.invalid;alternate.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddResponseCompression(options =>
        {
            options.Providers.Add<GzipCompressionProvider>();
            options.MimeTypes = ["application/json"];
        });
    }

    public static void Map(WebApplication app)
    {
        app.Use((http, next) =>
        {
            http.Response.Headers["X-Entered"] = "yes";
            return next(http);
        });
        // Keep the large JSON probe on the host's own BodyWriter.
        app.UseWhen(ctx => ctx.Request.Path.Value is "/dynamic" or "/asset",
            branch => branch.UseResponseCompression());
        app.MapHelloApi();

        var json = "{\"message\":\"" + new string('a', 4096) + "\"}";
        using var buffer = new MemoryStream();
        using (var gzip = new GZipStream(buffer, CompressionLevel.Fastest, leaveOpen: true))
            gzip.Write(Encoding.UTF8.GetBytes(json));
        var asset = buffer.ToArray();
        app.MapGet("/dynamic", () => Results.Text(json, "application/json"));
        app.MapGet("/asset", (HttpContext http) =>
        {
            http.Response.Headers.ContentEncoding = "gzip";
            return Results.Bytes(asset, "application/json");
        });
        app.MapGet("/problem", () => Results.Problem("No", statusCode: 422));
        app.MapGet("/invalid", () => Results.ValidationProblem(
            new Dictionary<string, string[]> { ["name"] = ["missing"] }));
        app.MapGet("/large/{n:int}", (int n) => Results.Ok(new Greeting(new string('a', n))));

        app.MapPost("/echo", (Greeting input) => Results.Ok(input));
        app.MapPost("/small", (Greeting input) => Results.Ok(input)).WithMetadata(new FourBytes());
        app.MapPost("/raw", async (HttpRequest request) =>
        {
            await request.Body.CopyToAsync(Stream.Null);
            return Results.Text("read");
        }).WithMetadata(new FourBytes());
        app.MapPost("/buffer", async (HttpRequest request) =>
        {
            request.EnableBuffering(bufferThreshold: 4, bufferLimit: 4);
            try { await request.Body.CopyToAsync(Stream.Null); }
            catch (IOException) { return Results.Text("limit", statusCode: 413); }
            return Results.Text("read");
        });
        app.MapGet("/completion-error", (HttpContext http) =>
        {
            http.Response.OnCompleted(() => throw new IOException("Synthetic completion failure"));
            return Results.Text("committed");
        });
        app.MapGet("/abort", (HttpContext http) =>
        {
            http.Abort();
            return Results.Text("must not escape");
        });
    }

    private sealed class FourBytes : IRequestSizeLimitMetadata
    {
        public long? MaxRequestBodySize => 4;
    }
}
