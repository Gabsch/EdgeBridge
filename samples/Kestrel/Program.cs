using System.Net;
using System.Text;
using EdgeBridge.Samples;

var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
builder.WebHost.UseKestrel(options => options.Listen(IPAddress.Loopback, 0));
var external = args.SingleOrDefault(a => a.StartsWith("--origin=", StringComparison.Ordinal))?[9..];
if (external is not null && (!Uri.TryCreate(external, UriKind.Absolute, out var address) ||
    address.Scheme != "http" || address.Host != "127.0.0.1" || address.PathAndQuery != "/" ||
    address.UserInfo.Length != 0 || address.Fragment.Length != 0))
    throw new ArgumentException("Expected a loopback HTTP test origin.");

using var client = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false, UseProxy = false })
{
    Timeout = TimeSpan.FromSeconds(10)
};
builder.Services.AddSingleton(client);
builder.Services.AddScoped<ISampleIo, LoopbackIo>();
builder.Services.AddSampleApi();
await using var app = builder.Build();
// Keep the synthetic inventory separate from the shared ASP.NET Core pipeline.
if (external is null)
{
    app.Map("/io", origin => origin.Run(async http =>
    {
        var key = http.Request.Path.Value!.TrimStart('/');
        if (key.StartsWith("Stock", StringComparison.Ordinal) && key.Length > 5 &&
            key.Length % 2 == 1 && key.AsSpan(5).IndexOfAnyExcept("0123456789ABCDEF") < 0)
        {
            var product = Encoding.UTF8.GetString(Convert.FromHexString(key.AsSpan(5)));
            if (product == "Unavailable") { http.Response.StatusCode = 503; return; }
            await http.Response.WriteAsync(product switch
            {
                "SoldOut" => "0", "Limited" => "2", "Malformed" => "?", _ => "1000"
            });
        }
        else await http.Response.WriteAsync("origin-" + key);
    }));
}
app.MapSampleApi();

await app.StartAsync();
client.BaseAddress = new Uri(external ?? app.Urls.Single());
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

internal sealed class LoopbackIo(HttpClient client) : ISampleIo
{
    public async Task<string> ExchangeAsync(string value, CancellationToken aborted, Action? onReading = null)
    {
        // With ResponseHeadersRead the client's timeout stops at the headers.
        // Apply one deadline to both the open and the bounded body read.
        using var operation = CancellationTokenSource.CreateLinkedTokenSource(aborted);
        operation.CancelAfter(client.Timeout);
        try
        {
            using var response = await client.GetAsync("io/" + value, HttpCompletionOption.ResponseHeadersRead, operation.Token);
            if (response.StatusCode != HttpStatusCode.OK) throw new IOException("Unexpected origin status.");
            onReading?.Invoke();
            await response.Content.LoadIntoBufferAsync(1024, operation.Token);
            return await response.Content.ReadAsStringAsync(operation.Token);
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or OperationCanceledException)
        {
            aborted.ThrowIfCancellationRequested();
            throw new IOException("Inventory transport failed.", ex);
        }
    }
}
