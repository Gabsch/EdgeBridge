using System.Net.Http.Headers;
using DocumentCheck;

var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:0");
Documents.Configure(builder);
if (!Bind("Verifier", "VERIFIER") || !Bind("documents", "DOCUMENT") ||
    Environment.GetEnvironmentVariable("VERIFIER_TOKEN") == Environment.GetEnvironmentVariable("DOCUMENT_TOKEN"))
    return 78;
await using var app = builder.Build();
Documents.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();
return 0;

bool Bind(string name, string prefix)
{
    var token = Environment.GetEnvironmentVariable(prefix + "_TOKEN");
    if (token is not { Length: 64 } || !token.All(char.IsAsciiHexDigit) ||
        !ushort.TryParse(Environment.GetEnvironmentVariable(prefix + "_PORT"), out var port) || port == 0)
        return false;
    builder.Services.AddHttpClient(name, client =>
    {
        client.BaseAddress = new Uri($"http://127.0.0.1:{port}/");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
    }).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
    {
        UseCookies = false, AllowAutoRedirect = false, UseProxy = false
    });
    return true;
}
