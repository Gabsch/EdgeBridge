using EdgeBridge.Runtime.Mono;
using static System.Threading.SynchronizationContext;

static void Check(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}

static void Throws<T>(Action action) where T : Exception
{
    try { action(); }
    catch (T) { return; }
    throw new InvalidOperationException($"Expected {typeof(T).Name}");
}

var scheduler = new RequestScheduler();
var ambient = new SynchronizationContext();
var previous = Current;
SetSynchronizationContext(ambient);
try
{
    int a = 0, b = 0;
    scheduler.Start("A", _ =>
    {
        var owner = Current!;
        Check(owner != ambient, "Missing owner context");
        for (int i = 0; i < 17; i++)
            owner.Post(_ =>
            {
                Check(Current == owner, "Wrong context inside callback");
                a++;
                SetSynchronizationContext(null); // Deliberately disturb the ambient context.
            }, null);
        return Task.FromResult("A");
    });
    Check(Current == ambient, "Start leaked its context");
    scheduler.Start("B", async token =>
    {
        await Task.Yield();
        token.ThrowIfCancellationRequested();
        b++;
        return "B";
    });
    Check(scheduler.Tick("A") is null && a == 16 && b == 0, "Budget or isolation failure");
    Check(Current == ambient && scheduler.ActiveCount == 2, "Premature release or leaked context");
    scheduler.Cancel("A");
    Check(scheduler.Tick("B") == "B" && b == 1 && a == 16, "B advanced or inherited cancellation from A");
    Check(scheduler.Tick("A") == "A" && a == 17, "Final queued callback lost");

    scheduler.Start("cancel", async token =>
    {
        await Task.Yield();
        token.ThrowIfCancellationRequested();
        return "unexpected";
    });
    scheduler.Cancel("cancel");
    Throws<OperationCanceledException>(() => scheduler.Tick("cancel"));
    scheduler.Start("fault", _ => Task.FromException<string>(new IOException()));
    Throws<IOException>(() => scheduler.Tick("fault"));
    Throws<IOException>(() => scheduler.Start("sync", _ => throw new IOException()));
    Check(scheduler.ActiveCount == 0 && Current == ambient, "Terminal failure leaked state");

    var pending = new TaskCompletionSource<string>();
    var canceled = false;
    scheduler.Start("orphan", token =>
    {
        token.Register(() => canceled = true);
        Current!.Post(_ => throw new IOException(), null);
        return pending.Task;
    });
    Check(scheduler.Tick("orphan") == "" && Current == ambient, "Callback fault must retire the host");
    scheduler.Cancel("orphan");
    Check(canceled && scheduler.ActiveCount == 1, "Incomplete owner must remain visible and cancelable");
    pending.SetResult("late");
    Check(scheduler.Tick("orphan") == "" && scheduler.ActiveCount == 0, "Late success revived a fatal owner");
}
finally { SetSynchronizationContext(previous); }

Console.WriteLine("PASS owner scheduling, callback budget, context restoration, cancellation and faults");
