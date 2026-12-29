using EdgeBridge.Hosting;
using HubCheck;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection;
WorkerHost.Configure(builder =>
{
    Hubs.Configure(builder);
    builder.Services.AddSingleton(typeof(HubConnectionHandler<>), typeof(ConnectionOwner<>));
}, Hubs.Map);
