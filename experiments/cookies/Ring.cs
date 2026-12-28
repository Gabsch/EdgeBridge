using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.AuthenticatedEncryption;
using Microsoft.AspNetCore.DataProtection.AuthenticatedEncryption.ConfigurationModel;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace TicketCheck;

// Test-only, externally provisioned key handles. No secret export or mutable key store.
public interface ICipher
{
    string Application { get; }
    IReadOnlyList<Guid> Ids { get; }
    byte[] Transform(Guid id, bool encrypt, byte[] input, byte[] aad);
}

public sealed class Ring : IKeyManager
{
    private readonly IReadOnlyCollection<IKey> keys;

    public static void Install(IServiceCollection services, ICipher cipher)
    {
        if (string.IsNullOrWhiteSpace(cipher.Application) || cipher.Ids.Count is < 1 or > 4 ||
            cipher.Ids.Contains(Guid.Empty) || cipher.Ids.Distinct().Count() != cipher.Ids.Count)
            throw new InvalidOperationException("Invalid test configuration.");
        services.AddDataProtection().SetApplicationName(cipher.Application).DisableAutomaticKeyGeneration();
        services.Replace(ServiceDescriptor.Singleton<IKeyManager>(new Ring(cipher)));
    }

    private Ring(ICipher cipher)
    {
        var now = DateTimeOffset.UtcNow;
        keys = cipher.Ids.Select((id, i) => (IKey)new Handle(cipher, id, now.AddDays(-1-i))).ToArray();
    }

    private sealed class Handle(ICipher cipher, Guid id, DateTimeOffset active) : IKey, IAuthenticatedEncryptor
    {
        public Guid KeyId => id;
        public DateTimeOffset CreationDate => active;
        public DateTimeOffset ActivationDate => active;
        public DateTimeOffset ExpirationDate => active.AddDays(30);
        public bool IsRevoked => false;
        public IAuthenticatedEncryptorDescriptor Descriptor => throw new NotSupportedException();
        public IAuthenticatedEncryptor CreateEncryptor() => this;
        public byte[] Encrypt(ArraySegment<byte> plaintext, ArraySegment<byte> additionalAuthenticatedData)
            => cipher.Transform(id, true, plaintext.ToArray(), additionalAuthenticatedData.ToArray());
        public byte[] Decrypt(ArraySegment<byte> ciphertext, ArraySegment<byte> additionalAuthenticatedData)
            => cipher.Transform(id, false, ciphertext.ToArray(), additionalAuthenticatedData.ToArray());
    }

    public IReadOnlyCollection<IKey> GetAllKeys() => keys;
    public CancellationToken GetCacheExpirationToken() => CancellationToken.None;
    public IKey CreateNewKey(DateTimeOffset activationDate, DateTimeOffset expirationDate) => throw new NotSupportedException();
    public void RevokeKey(Guid keyId, string? reason = null) => throw new NotSupportedException();
    public void RevokeAllKeys(DateTimeOffset revocationDate, string? reason = null) => throw new NotSupportedException();
}
