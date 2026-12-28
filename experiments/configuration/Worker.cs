using System.Runtime.InteropServices.JavaScript;
using ConfigCheck;
using EdgeBridge.Hosting;

WorkerHost.Configure(builder =>
{
    using var global = JSHost.GlobalThis;
    Inventory.Configure(builder, global.GetPropertyAsString("__publicFixture"),
        global.GetPropertyAsString("__publicEndpoint"));
}, Inventory.Map);
