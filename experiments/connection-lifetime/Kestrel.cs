using HubCheck;
var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:0");
builder.Logging.ClearProviders();
Hubs.Configure(builder);
builder.Services.AddScoped<IExchange, NativeExchange>();
await using var app = builder.Build();
Hubs.Map(app);
await app.StartAsync();
Console.WriteLine(new Uri(app.Urls.Single()).Port);
await app.WaitForShutdownAsync();

internal sealed class NativeExchange : IExchange
{
    public Task<string> Read(CancellationToken token) => Task.FromResult("native");
}
