using System.Net.Http.Headers;
using IdentityCheck;

var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Logging.ClearProviders();
var credential = Environment.GetEnvironmentVariable("VERIFIER_TOKEN");
if (credential is not {Length:64} || !credential.All(char.IsAsciiHexDigit) ||
    !ushort.TryParse(Environment.GetEnvironmentVariable("VERIFIER_PORT"), out var port) || port == 0) return 78;
Probe.Configure(builder);
builder.Services.AddHttpClient("Verifier", client =>
{
    client.BaseAddress = new Uri($"http://127.0.0.1:{port}/");
    client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", credential);
}).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
{
    UseCookies = false, AllowAutoRedirect = false, UseProxy = false
});
await using var app = builder.Build();
Probe.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
return 0;
