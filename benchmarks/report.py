"""Recompute the table from raw observations. Refuse partial or failed comparisons."""
import argparse
import json
from math import ceil
from pathlib import Path


def check(ok, message):
    if not ok:
        raise ValueError(message)


def pct(values, p):
    return sorted(values)[ceil(len(values) * p / 100) - 1]


def stats(values, divisor):
    points = [0, 50, 95, 99, 100] if len(values) >= 100 else [0, 50, 100]
    return ' '.join(f'p{p}={pct(values, p) / divisor:.3f}' if p else
                    f'min={min(values) / divisor:.3f}' for p in points)


def validate(data, targets, rounds, count):
    trials = data['trials']
    check(data['schema'] == 1 and 'failure' not in data and rounds > 0 and
          count > 0 and count % 8 == 0 and len(trials) == 3 * rounds, 'Incomplete run')
    phases = {'first': (1, 1), 'warmup': (8, 16), 'serial': (1, count), 'waves': (8, count)}
    for i, t in enumerate(trials):
        check(t['target'] == targets[(i // 3 + i % 3) % 3] and t['round'] == i // 3,
              'Missing or reordered trial')
        check(t['listenNs'] > 0 and t['ready']['peakKiB'] > 0 and t['ready']['cpuNs'] >= 0,
              'Bad startup data')
        for k, (width, n) in phases.items():
            phase = t[k]
            errors = [v for v in phase['values'] if type(v) is not int or v <= 0]
            check(not errors, f"Failed {t['target']} {k} in round {t['round']}: {errors}")
            check(phase['width'] == width and len(phase['values']) == n and
                  phase['wallNs'] >= max(phase['values']) and phase['peakKiB'] > 0 and
                  phase['cpuNs'] >= 0, 'Invalid phase or sample count')

    return phases


def local(data):
    trials, rounds, count = data['trials'], data['rounds'], data['count']
    targets = ['js', 'mono', 'aspnet']
    phases = validate(data, targets, rounds, count)
    check(len({(v['date'], tuple(v['flags'])) for v in data['bundles'].values()}) == 1,
          'Compatibility mismatch')
    print(data['environment'])
    for target in targets:
        rows = [t for t in trials if t['target'] == target]
        b = data['bundles'][target]
        peak = max(t[k]['peakKiB'] for t in rows for k in ['ready', *phases])
        print(f"{target} {b['raw']} B / {b['gzipSum']} B gzip sum, peak {peak/1024:.2f} MiB",
              f"0 errors / {rounds*(17+2*count)} responses, digest {b['digest']}")
        print('  listen ms', stats([t['listenNs'] for t in rows], 1e6),
              f"mean process CPU {sum(t['ready']['cpuNs'] for t in rows)/rounds/1e6:.3f} ms")
        for k in ('first', 'serial', 'waves'):
            v = [value for t in rows for value in t[k]['values']]
            cpu = sum(t[k]['cpuNs'] for t in rows) / len(v)
            print(f'  {k} ms n={len(v)}', stats(v, 1e6), f'mean CPU/request {cpu/1000:.2f} us')


def timers(data, stock, guarded):
    targets = ['stock', 'checkpoint', 'guarded' if guarded else 'immediate']
    check(data['stock'] == stock, 'Different ASP.NET Core input bundle')
    validate(data, targets, 6, 64)
    print('Disposable timer controls, 0 errors / 2610 responses')
    for target in targets:
        rows = [t for t in data['trials'] if t['target'] == target]
        for k in ('serial', 'waves'):
            values = [v for t in rows for v in t[k]['values']]
            print(f'  {target} {k} ms n={len(values)}', stats(values, 1e6))


def hosted(data):
    from hosted import ASSEMBLY, REVISION
    check(data['applicationRevision'] == REVISION and data['managedAssemblyId'] == ASSEMBLY,
          'Hosted build identity mismatch')
    samples = data['samples']
    check(data['schema'] == 1 and len(samples) == 22 and data['failures'] == 0,
          'Missing or failed Sites samples')
    for i, s in enumerate(samples):
        wave = 0 if i < 10 else 1 + (i - 10) // 4
        check(s['status'] == 200 and s['error'] is None and 0 < s['ttfbUs'] <= s['totalUs']
              and s['wave'] == wave and s['phase'] == ('wave' if wave else 'sequential' if i else 'first'),
              'Invalid Sites sample')
    print('Separate hosted sample', data['applicationRevision'], '0 errors / 22 responses')
    for k in ('first', 'sequential', 'wave'):
        times = [s['totalUs'] for s in samples if s['phase'] == k]
        print(f'  {k} ms n={len(times)}', stats(times, 1000))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('local', type=Path)
    parser.add_argument('--hosted', type=Path)
    parser.add_argument('--timers', type=Path)
    parser.add_argument('--guarded', type=Path)
    args = parser.parse_args()
    data = json.loads(args.local.read_text())
    local(data)
    if args.timers:
        timers(json.loads(args.timers.read_text()), data['bundles']['aspnet']['digest'], False)
    if args.guarded:
        timers(json.loads(args.guarded.read_text()), data['bundles']['aspnet']['digest'], True)
    if args.hosted:
        hosted(json.loads(args.hosted.read_text()))
