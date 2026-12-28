using CustomAuthorizationFailureResponse;
using Microsoft.AspNetCore.Mvc.ApplicationParts;

// The sample normally owns the entry assembly. Both external launchers must
// discover its controller instead of looking in Kestrel or the Worker entry.
public sealed class Launch
{
    private Startup startup = null!;

    public void Configure(WebApplicationBuilder builder)
    {
        startup = new Startup(builder.Configuration);
        startup.ConfigureServices(builder.Services);
        builder.Services.AddMvcCore().ConfigureApplicationPartManager(parts =>
        {
            parts.ApplicationParts.Clear();
            parts.ApplicationParts.Add(new AssemblyPart(typeof(Startup).Assembly));
        });
    }

    public void Map(WebApplication app) => startup.Configure(app, app.Environment);
}
