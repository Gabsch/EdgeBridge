using System.Reflection.Emit;

namespace EdgeBridge.Compatibility;

internal record Observation(string Feature, string Api, string? Contract = null, bool? Anonymous = null,
    bool? DirectContextAccessor = null);

// Only known framework owners count. In particular a method called Serialize on
// an application class tells us nothing about its JSON behavior.
internal static class Rules
{
    internal static Observation? Match(Target call, OpCode previous, Target? producer, HashSet<string> contexts,
        bool allocation)
    {
        var (owner, name, signature, args, _) = call;
        const string options = "System.Text.Json.JsonSerializerOptions";
        if (allocation && name == ".ctor")
        {
            if (owner == options) return new("jsonSetup", "JsonSerializerOptions");
            // The context's actual type name can contain application data.
            if (contexts.Contains(owner)) return new("jsonSetup", "JsonSerializerContext subclass");
        }
        bool json = owner switch
        {
            "System.Text.Json.JsonSerializer" => name is "Serialize" or "SerializeAsync" or
                "SerializeToUtf8Bytes" or "SerializeToDocument" or "SerializeToElement" or "SerializeToNode" or
                "Deserialize" or "DeserializeAsync" or "DeserializeAsyncEnumerable",
            "System.Net.Http.Json.HttpClientJsonExtensions" or "System.Net.Http.Json.HttpContentJsonExtensions"
                or "Microsoft.AspNetCore.Http.HttpResponseJsonExtensions"
                or "Microsoft.AspNetCore.Http.HttpRequestJsonExtensions" => name is "ReadFromJsonAsync" or
                "WriteAsJsonAsync" or "ReadFromJsonAsAsyncEnumerable" or "GetFromJsonAsync" or
                "GetFromJsonAsAsyncEnumerable" or "DeleteFromJsonAsync" or "PostAsJsonAsync" or
                "PutAsJsonAsync" or "PatchAsJsonAsync",
            "Microsoft.AspNetCore.Http.Results" or "Microsoft.AspNetCore.Http.TypedResults" => name == "Json",
            "System.Net.Http.Json.JsonContent" => name == "Create",
            _ => false
        };
        if (json)
        {
            var parameters = signature.ParameterTypes;
            var contract = parameters.Any(IsTypeInfo) ? "type-info" :
                parameters.Contains("System.Text.Json.Serialization.JsonSerializerContext") ? "context" :
                owner == "System.Text.Json.JsonSerializer" && parameters.Length > 0 && parameters[^1] == options &&
                    (previous == OpCodes.Ldnull || producer is {Owner:options, Name:"get_Default"}) ? "default-options" :
                parameters.Contains(options) ? "options" : "implicit";
            bool anonymous = args.Any(a => a.Contains("<>f__AnonymousType", StringComparison.Ordinal) ||
                a.Contains("VB$AnonymousType", StringComparison.Ordinal));
            bool direct = contract == "type-info" && producer is { } member && contexts.Contains(member.Owner) &&
                member.Name.StartsWith("get_", StringComparison.Ordinal) && IsTypeInfo(member.Signature.ReturnType);
            return new("json", owner + "." + name, contract, anonymous, direct);
        }

        // Category and action labels are fixed. Never echo user method names or literal arguments here.
        if (owner is "System.Net.Http.HttpClient" or "System.Net.Http.IHttpClientFactory" or
            "System.Net.Http.HttpClientFactoryExtensions" or
            "Microsoft.Extensions.DependencyInjection.HttpClientFactoryServiceCollectionExtensions")
            return new("http", "HTTP client");
        if (!owner.StartsWith("Microsoft.", StringComparison.Ordinal)) return null;
        if (owner.StartsWith("Microsoft.Extensions.Configuration.", StringComparison.Ordinal) ||
            owner.StartsWith("Microsoft.Extensions.Options.", StringComparison.Ordinal) ||
            name is "get_Configuration" or "ConfigureAppConfiguration")
            return new("configuration", "Configuration or options");
        if (owner.StartsWith("Microsoft.AspNetCore.Authentication.", StringComparison.Ordinal) ||
            owner.StartsWith("Microsoft.AspNetCore.Authorization.", StringComparison.Ordinal) ||
            name is "AddAuthentication" or "AddAuthorization" or "AddCookie" or "RequireAuthorization" or
                "UseAuthentication" or "UseAuthorization")
            return new("authentication", "Authentication or authorization");
        if (name is "AddHostedService" or "UseHostedService" ||
            owner is "Microsoft.Extensions.Hosting.IHostedService" or "Microsoft.Extensions.Hosting.BackgroundService")
            return new("hostedServices", "Host lifecycle");
        if (owner.StartsWith("Microsoft.Extensions.Caching.", StringComparison.Ordinal) ||
            owner is "Microsoft.AspNetCore.Http.ISession" or "Microsoft.AspNetCore.Http.SessionExtensions" ||
            name is "AddSession" or "UseSession" or "get_Session" or "AddMemoryCache" or
                "AddDistributedMemoryCache" or "AddStackExchangeRedisCache")
            return new("state", "Session or cache");
        if (owner.StartsWith("Microsoft.AspNetCore.Http.", StringComparison.Ordinal) &&
            (name == "ReadFormAsync" || owner.Contains("FormFile", StringComparison.Ordinal)))
            return new("uploads", "Multipart or form");
        return null;
    }

    internal static bool IsTypeInfo(string type) =>
        type is "System.Text.Json.Serialization.Metadata.JsonTypeInfo" ||
        type.StartsWith("System.Text.Json.Serialization.Metadata.JsonTypeInfo`1[", StringComparison.Ordinal);
}
