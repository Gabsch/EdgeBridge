namespace EdgeBridge.Samples;

public sealed record CreateOrder(string Product, int Quantity);
public sealed record Order(Guid Id, string Product, int Quantity);

public interface IOrderService
{
    Task<Order> CreateAsync(CreateOrder request, CancellationToken cancellationToken);
}

// This sample issues a synthetic receipt. It never writes to a store.
internal sealed class OrderService : IOrderService
{
    public async Task<Order> CreateAsync(CreateOrder request, CancellationToken cancellationToken)
    {
        await Task.Yield();
        cancellationToken.ThrowIfCancellationRequested();
        if (string.IsNullOrWhiteSpace(request.Product) || request.Product.Length > 120 ||
            request.Quantity is < 1 or > 1000)
            throw new InvalidOrderException();
        return new Order(Guid.NewGuid(), request.Product, request.Quantity);
    }
}

internal sealed class InvalidOrderException : Exception;
