using System.Diagnostics.CodeAnalysis;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace HubCheck;

// Only for disposable loopback tests. The connected hub has no external I/O.
// Keep the original application task observable by the framework for its entire lifetime.
public sealed class ConnectionOwner<[DynamicallyAccessedMembers(
    DynamicallyAccessedMemberTypes.PublicConstructors | DynamicallyAccessedMemberTypes.PublicMethods)] T>(
    HubLifetimeManager<T> manager, IHubProtocolResolver resolver, IOptions<HubOptions> options,
    IOptions<HubOptions<T>> specific, ILoggerFactory logger, IUserIdProvider users, IServiceScopeFactory scopes)
    : HubConnectionHandler<T>(manager, resolver, options, specific, logger, users, scopes) where T : Hub
{
    public override Task OnConnectedAsync(ConnectionContext connection)
    {
        return Task.Run(() => base.OnConnectedAsync(connection));
    }
}
