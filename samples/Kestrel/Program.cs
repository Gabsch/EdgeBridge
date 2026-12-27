using System.Net;
using EdgeBridge.Samples;

var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
builder.WebHost.UseKestrel(options => options.Listen(IPAddress.Loopback, 0));
builder.Services.AddSampleApi();
await using var app = builder.Build();
app.MapSampleApi();

await app.StartAsync();
Console.WriteLine($"SAMPLE_LISTENING={app.Urls.Single()}");
if (args.Contains("--test"))
{
    await Console.In.ReadLineAsync();
    await app.StopAsync();
}
else
{
    await app.WaitForShutdownAsync();
}
