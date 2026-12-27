using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Threading.Tasks;
[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]

public static partial class Probe
{
    private static int calls;

    public static void Main() {}

    [JSExport]
    public static string Describe() =>
        $"{RuntimeInformation.FrameworkDescription}|{RuntimeInformation.RuntimeIdentifier}|{RuntimeInformation.ProcessArchitecture}|{typeof(Probe).Assembly.ManifestModule.ModuleVersionId}";

    [JSExport]
    public static string Transform(string input)
    {
        if (input.Length is < 1 or > 64 || !System.Linq.Enumerable.All(input, char.IsAsciiLetterOrDigit))
            throw new ArgumentException("Expected 1..64 ASCII alphanumerics");
        var chars = input.ToUpperInvariant().ToCharArray();
        Array.Reverse(chars);
        return $"{++calls}|{new string(chars)}";
    }

    [JSImport("roundTrip", "edgebridge")]
    private static partial Task<string> RoundTrip(string input);

    [JSExport]
    public static async Task<string> TransformAsync(string input)
    {
        var reply = await RoundTrip(input);
        return Transform(reply);
    }
}
