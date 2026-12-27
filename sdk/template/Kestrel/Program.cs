using EdgeBridgeStarter;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddHelloApi();
var app = builder.Build();
app.MapHelloApi();
app.Run();
