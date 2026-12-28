using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace TransportCheck;

public static class BoundaryProbe
{
    private sealed class Stamp : DelegatingHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken token)
        {
            req.Headers.Add("X-Stamp", "yes");
            return base.SendAsync(req, token);
        }
    }

    public static void Configure(WebApplicationBuilder builder)
    {
        // workerd routes globalOutbound exclusively to the synthetic origin.
        // On Kestrel the launcher supplies that listener's OS-assigned port.
        int port = OperatingSystem.IsBrowser() ? 80 :
            int.Parse(Environment.GetEnvironmentVariable("EDGEBRIDGE_PROBE_PORT")
                ?? throw new InvalidOperationException("Missing loopback listener."));
        var origin = new Uri($"http://127.0.0.1:{port}/probe/");
        builder.Configuration["AllowedHosts"] = "sample.invalid";
        builder.Services.AddHelloApi();
        builder.Services.AddTransient<Stamp>();
        builder.Services.AddHttpClient("probe", client =>
        {
            client.BaseAddress = origin;
            client.Timeout = TimeSpan.FromSeconds(2);
        }).AddHttpMessageHandler<Stamp>();
    }

    public static void Map(WebApplication app)
    {
        app.MapGet("/last", () => Results.Text("healthy"));
        app.MapGet("/out/{name}/{mode}", async (string name, string mode, HttpContext http) =>
        {
            if (name.Length > 48 || !name.All(char.IsAsciiLetterOrDigit) || mode is not ("simple" or "stream"))
                return Results.BadRequest();

            var factory = http.RequestServices.GetRequiredService<IHttpClientFactory>();
            using var client = factory.CreateClient("probe");
            var token = http.RequestAborted;
            try
            {
                if (mode == "simple") return Results.Text(await client.GetStringAsync(name, token));
                await Task.Yield();
                using var response = await client.GetAsync(name, HttpCompletionOption.ResponseHeadersRead, token);
                response.EnsureSuccessStatusCode();
                await Task.Yield();
                return Results.Text(await response.Content.ReadAsStringAsync(token));
            }
            catch (OperationCanceledException)
            {
                return Results.Text("canceled", statusCode: 422);
            }
            catch (HttpRequestException ex) when (ex.GetBaseException().Message.Contains(
                "Cannot perform I/O on behalf of a different request", StringComparison.Ordinal))
            {
                return Results.Text("ownership", statusCode: 422);
            }
        });
    }
}
