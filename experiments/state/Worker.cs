using EdgeBridge.Hosting;
using LifetimeCheck;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.DataProtection;

WorkerHost.Configure(builder =>
{
    builder.Services.AddDataProtection().SetApplicationName("LifetimeCheck").UseEphemeralDataProtectionProvider();
    Probe.Configure(builder);
}, Probe.Map);
