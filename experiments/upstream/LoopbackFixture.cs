namespace Microsoft.AspNetCore.Routing.FunctionalTests;

// The pinned test authorities are only Host values. TCP always goes to the
// selected loopback port, without proxies, DNS resolution or redirects.
public sealed class RoutingTestFixture<TStartup> : IDisposable
{
    private readonly List<HttpClient> clients = [];

    public HttpClient CreateClient(string baseAddress)
    {
        if (!ushort.TryParse(Environment.GetEnvironmentVariable("ROUTING_TEST_PORT"), out var port) || port == 0)
            throw new InvalidOperationException("Expected a loopback test listener.");

        string host = baseAddress switch
        {
            "http://localhost" or "http://localhost:5001" or
            "http://127.0.0.1" or "http://127.0.0.1:8888" or
            "http://9000.0.0.1" or "http://9000.0.0.1:8888" or
            "http://9000.0.0.1:5000" or "http://9000.0.0.1:5001" or
            "http://contoso.com" or "http://www.contoso.com" => baseAddress["http://".Length..],
            _ => throw new InvalidOperationException("Unknown test authority.")
        };

        var client = new HttpClient(new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseProxy = false,
            UseCookies = false
        })
        {
            Timeout = TimeSpan.FromSeconds(10),
            BaseAddress = new Uri($"http://127.0.0.1:{port}/")
        };
        client.DefaultRequestHeaders.Host = host;
        clients.Add(client);
        return client;
    }

    public void Dispose()
    {
        foreach (var client in clients) client.Dispose();
    }
}
