using Microsoft.Extensions.DependencyInjection;
using EdgeBridge.Hosting;
using RazorProbe;
using TicketCheck;

WorkerHost.Configure(builder =>
{
    Ring.Install(builder.Services, new WorkerCipher());
    Site.Configure(builder);
    builder.Services.AddSingleton(typeof(Microsoft.AspNetCore.SignalR.HubConnectionHandler<>), typeof(HubCheck.ConnectionOwner<>));
}, Site.Map);
