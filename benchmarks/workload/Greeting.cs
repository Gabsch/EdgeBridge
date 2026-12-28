using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;

[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]

public static partial class Direct
{
    public static void Main() { }

    [JSExport]
    public static string Render(string name) =>
        JsonSerializer.Serialize(new Greeting($"Hello {name}"), HelloJson.Default.Greeting);
}

// Match the template's DTO and source-generated JSON contract.
public sealed record Greeting(string Message);

[JsonSerializable(typeof(Greeting))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
internal partial class HelloJson : JsonSerializerContext;
