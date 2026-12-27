using System.Globalization;
using System.Text;

namespace EdgeBridge.Samples;

public sealed record CreateOrder(string Product, int Quantity);
public sealed record Order(Guid Id, string Product, int Quantity);

public interface IOrderService
{
    Task<Order> CreateAsync(CreateOrder request, CancellationToken cancellationToken);
}

// This sample issues a synthetic receipt. It never writes to a store.
internal sealed class OrderService(InventoryClient inventory) : IOrderService
{
    public async Task<Order> CreateAsync(CreateOrder request, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (string.IsNullOrWhiteSpace(request.Product) || request.Product.Length > 120 ||
            request.Quantity is < 1 or > 1000)
            throw new InvalidOrderException();

        var available = await inventory.AvailableAsync(request.Product, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (available < request.Quantity) throw new OutOfStockException();
        return new Order(Guid.NewGuid(), request.Product, request.Quantity);
    }
}

internal sealed class InvalidOrderException : Exception;

internal sealed class OutOfStockException : Exception;
internal sealed class InventoryUnavailableException : Exception;

// Only the transport varies. The stock key, validation and cancellation policy
// live in the same assembly on Kestrel and both WebAssembly hosts.
internal sealed class InventoryClient(ISampleIo transport, RequestScope scope)
{
    public async Task<int> AvailableAsync(string product, CancellationToken cancellationToken)
    {
        var key = "Stock" + Convert.ToHexString(Encoding.UTF8.GetBytes(product));
        try
        {
            Console.WriteLine($"SAMPLE_INVENTORY_OPEN={scope.Id}");
            var result = await transport.ExchangeAsync(key, cancellationToken,
                () => Console.WriteLine($"SAMPLE_INVENTORY_READ={scope.Id}"));
            cancellationToken.ThrowIfCancellationRequested();
            if (result.Length is < 1 or > 9 ||
                !int.TryParse(result, NumberStyles.None, CultureInfo.InvariantCulture, out var units))
                throw new InventoryUnavailableException();
            return units;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            Console.WriteLine($"SAMPLE_INVENTORY_CANCELED={scope.Id}");
            throw;
        }
        catch (IOException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            throw new InventoryUnavailableException();
        }
    }
}
