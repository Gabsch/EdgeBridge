using Microsoft.AspNetCore.Routing.FunctionalTests;

namespace Microsoft.AspNetCore.Mvc.Testing;

// Test transport only. The baseline uses Microsoft's real WebApplicationFactory.
// This external test project has no reference to Microsoft.AspNetCore.Mvc.Testing.
public sealed class WebApplicationFactory<TStartup> : IDisposable
{
    private readonly RoutingTestFixture<TStartup> fixture = new();

    public HttpClient CreateClient() => fixture.CreateClient("http://localhost");

    public void Dispose() => fixture.Dispose();
}
