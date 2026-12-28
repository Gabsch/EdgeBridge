using System.Runtime.InteropServices.JavaScript;
using System.Security.Cryptography;

namespace TicketCheck;

public sealed partial class WorkerCipher : ICipher
{
    [JSImport("globalThis.ticketCheck.application")]
    private static partial string Name();
    [JSImport("globalThis.ticketCheck.ids")]
    private static partial string KeyList();
    [JSImport("globalThis.ticketCheck.transform")]
    private static partial byte[] Apply(string id, bool encrypt, byte[] input, byte[] aad);

    public string Application { get; } = Name();
    public IReadOnlyList<Guid> Ids { get; } = KeyList().Split(',').Select(Guid.Parse).ToArray();

    public byte[] Transform(Guid id, bool encrypt, byte[] input, byte[] aad)
    {
        try { return Apply(id.ToString("D"), encrypt, input, aad); }
        catch (JSException) { throw new CryptographicException("Ticket operation failed."); }
    }
}
