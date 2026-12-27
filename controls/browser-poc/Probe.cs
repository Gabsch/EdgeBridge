using System.Runtime.InteropServices;
using Workers;

public static class Probe
{
    private static int calls;

    [FetchEvent]
    public static async Task<Response> FetchAsync(Request request, Env environment, Context context)
    {
        if (request.Method != "POST" || request.Path != "/probe")
            return Response.Text("Use POST /probe", 404);

        var input = await request.TextAsync();
        if (input.Length is < 1 or > 64 || !input.All(char.IsAsciiLetterOrDigit))
            return Response.Text("Supply 1 to 64 ASCII letters or digits", 400);

        int call = ++calls;
        await Task.Yield();
        string result = new string(input.Reverse().ToArray()).ToUpperInvariant();
        return Response.Text($"{RuntimeInformation.FrameworkDescription}|{RuntimeInformation.RuntimeIdentifier}|{RuntimeInformation.ProcessArchitecture}|{call}|{result}");
    }
}
