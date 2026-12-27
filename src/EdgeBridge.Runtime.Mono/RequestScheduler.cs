#nullable enable
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace EdgeBridge.Runtime.Mono;

// For single-threaded Mono only. Each invocation gets its own continuation
// queue. Work that bypasses SynchronizationContext is outside this contract.
internal sealed class RequestScheduler
{
    private const int CallbacksPerTick = 16;
    private const string Fatal = "";
    private readonly Dictionary<string, Owner> active = new(StringComparer.Ordinal);

    public int ActiveCount => active.Count;

    public void Start(string id, Func<CancellationToken, Task<string>> dispatch)
    {
        var owner = Register(id);
        try
        {
            owner.Run(() => owner.Response = dispatch(owner.Lifetime.Token)
                ?? throw new InvalidOperationException("Dispatch must return a task."));
        }
        catch
        {
            Release(id, owner);
            throw;
        }
    }

    // null means pending. The empty string requires isolate retirement.
    // A fault in the application task propagates as a normal request failure.
    public string? Tick(string id)
    {
        if (!active.TryGetValue(id, out var owner) || owner.Response is not { } response)
            return Fatal;

        if (!owner.Failed)
        {
            try { owner.Drain(); }
            catch { owner.Failed = true; }
        }

        // Never report an abandoned operation as drained. On fatal failure
        // keep incomplete owners visible and cancelable until isolate recycle.
        if (!response.IsCompleted || !owner.Idle) return owner.Failed ? Fatal : null;
        try
        {
            if (owner.Failed)
            {
                _ = response.Exception;
                return Fatal;
            }
            return response.GetAwaiter().GetResult() ?? Fatal;
        }
        finally { Release(id, owner); }
    }

    public void Cancel(string id)
    {
        if (active.TryGetValue(id, out var owner)) owner.Lifetime.Cancel();
    }

    // Comparison only. Leave continuations and task marshalling to Mono.
    public async Task<string> DispatchDirectAsync(string id, Func<CancellationToken, Task<string>> dispatch)
    {
        var owner = Register(id);
        try { return await dispatch(owner.Lifetime.Token); }
        finally { Release(id, owner); }
    }

    private Owner Register(string id)
    {
        ArgumentException.ThrowIfNullOrEmpty(id);
        if (active.ContainsKey(id)) throw new InvalidOperationException("Duplicate active invocation ID.");
        var owner = new Owner();
        active.Add(id, owner);
        return owner;
    }

    private void Release(string id, Owner owner)
    {
        active.Remove(id);
        owner.Lifetime.Dispose();
    }

    private sealed class Owner : SynchronizationContext
    {
        private readonly Queue<(SendOrPostCallback Run, object? State)> queue = new();
        private int operations;

        public CancellationTokenSource Lifetime { get; } = new();
        public Task<string>? Response { get; set; }
        public bool Failed { get; set; }
        public bool Idle => queue.Count == 0 && operations == 0;

        public override SynchronizationContext CreateCopy() => this;
        public override void Post(SendOrPostCallback d, object? state) => queue.Enqueue((d, state));
        public override void OperationStarted() => operations++;
        public override void OperationCompleted() => operations--;

        public void Run(Action callback)
        {
            var previous = Current;
            SetSynchronizationContext(this);
            try { callback(); }
            finally { SetSynchronizationContext(previous); }
        }

        public void Drain()
        {
            for (int i = 0; i < CallbacksPerTick && queue.TryDequeue(out var callback); i++)
                Run(() => callback.Run(callback.State));
        }
    }
}
