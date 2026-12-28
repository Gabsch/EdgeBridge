using System.Security.Cryptography;
using System.Text.Json;

namespace TicketCheck;

public sealed class NativeCipher : ICipher
{
    private readonly Dictionary<Guid, byte[]> keys = new();
    public string Application { get; }
    public IReadOnlyList<Guid> Ids { get; }

    public NativeCipher()
    {
        try
        {
            using var json = JsonDocument.Parse(Environment.GetEnvironmentVariable("TEST_RING") ?? "");
            var root = json.RootElement;
            Application = root.GetProperty("application").GetString() ?? "";
            var ids = new List<Guid>();
            foreach (var item in root.GetProperty("keys").EnumerateArray())
            {
                var id = item.GetProperty("id").GetGuid();
                var bytes = item.GetProperty("material").GetBytesFromBase64();
                if (bytes.Length != 32 || !keys.TryAdd(id, bytes)) throw new InvalidOperationException();
                ids.Add(id);
            }
            Ids = ids;
        }
        catch (Exception e) when (e is JsonException or FormatException or InvalidOperationException or KeyNotFoundException)
        {
            throw new InvalidOperationException("Invalid test configuration.");
        }
    }

    // Test interoperability with the host's built-in AES-GCM. One 96-bit
    // nonce per operation, ciphertext, then the full 128-bit tag.
    public byte[] Transform(Guid id, bool encrypt, byte[] input, byte[] aad)
    {
        using var aead = new AesGcm(keys[id], 16);
        if (encrypt)
        {
            var output = new byte[12 + input.Length + 16];
            var nonce = output.AsSpan(0, 12);
            RandomNumberGenerator.Fill(nonce);
            aead.Encrypt(nonce, input, output.AsSpan(12, input.Length), output.AsSpan(^16), aad);
            return output;
        }
        if (input.Length < 28) throw new CryptographicException();
        var plaintext = new byte[input.Length - 28];
        aead.Decrypt(input.AsSpan(0,12), input.AsSpan(12,plaintext.Length), input.AsSpan(^16), plaintext, aad);
        return plaintext;
    }
}
