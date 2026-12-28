namespace Microsoft.AspNetCore.Routing.FunctionalTests;

// Replace only the test transport. Never accept a URL or follow redirects.
public sealed class RoutingTestFixture<TStartup> : IDisposable
{
    private readonly List<HttpClient> clients = [];

    public HttpClient CreateClient(string baseAddress)
    {
        if (baseAddress != "http://localhost" ||
            !ushort.TryParse(Environment.GetEnvironmentVariable("ROUTING_TEST_PORT"), out var port) || port == 0)
            throw new InvalidOperationException("Expected a loopback test listener.");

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
        client.DefaultRequestHeaders.Host = "localhost";
        clients.Add(client);
        return client;
    }

    public void Dispose()
    {
        foreach (var client in clients) client.Dispose();
    }
}
