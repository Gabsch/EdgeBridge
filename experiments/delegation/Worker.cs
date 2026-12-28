using System.Buffers;
using ArchiveCheck;
using EdgeBridge.Hosting;
using Microsoft.Extensions.DependencyInjection;
using System.Runtime.InteropServices.JavaScript;

WorkerHost.Configure(builder =>
{
    builder.Services.AddHelloApi();
    builder.Services.AddSingleton<IArchive>(HostArchive.Selected() switch
    {
        0 => new FrameworkArchive(),
        1 => new HostArchive(),
        2 => new ViewArchive(),
        _ => throw new InvalidOperationException()
    });
}, Archive.Map);

internal sealed partial class HostArchive : IArchive
{
    [JSImport("globalThis.archiveCheck.selected")]
    internal static partial int Selected();
    [JSImport("globalThis.archiveCheck.compress")]
    private static partial byte[] CompressNative(byte[] input);
    public void Compress(byte[] input, IBufferWriter<byte> output) => Archive.Copy(CompressNative(input), output);
}

internal sealed partial class ViewArchive : IArchive
{
    [JSImport("globalThis.archiveCheck.into")]
    private static partial int Into(byte[] input, [JSMarshalAs<JSType.MemoryView>] Span<byte> destination);
    public void Compress(byte[] input, IBufferWriter<byte> output)
    {
        // Test a worst-case reservation. The view is valid only for this call.
        var destination = output.GetSpan(checked(input.Length + 128));
        var written = Into(input, destination);
        if ((uint)written > (uint)destination.Length) throw new InvalidOperationException();
        output.Advance(written);
    }
}
