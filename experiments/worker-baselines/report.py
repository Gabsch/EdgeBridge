"""Recompute the table only from complete records."""
import json
import re
import sys
from math import ceil
from pathlib import Path
from statistics import median

from matrix import NATIVE_DIGESTS, WARMUP, WIDTH, check, matrix, order


def pct(values, p):
    return sorted(values)[ceil(len(values)*p/100) - 1]


def validate(data):
    rounds, count = data['rounds'], data['count']
    expected = [(i, name, target) for i in range(rounds) for name, target in order(i, data.get('native'))]
    rows = data['trials']
    check(data['schema'] == 1 and rounds > 0 and count > 0 and
          [(r['round'], r['workload'], r['target']) for r in rows] == expected, 'Incomplete run')
    for r in rows:
        wanted = WARMUP + 1 + count + WIDTH + 3 if r['workload'] == 'quote' else 0
        check(r['disposed'] == wanted, 'Wrong scope count')
        check(r['listenNs'] > 0 and r['ready']['peakKiB'] > 0, 'Invalid startup record')
        for phase, n in [('first', 1), ('warmup', WARMUP), ('serial', count)]:
            p = r[phase]
            check(len(p['values']) == n and all(type(v) is int and v > 0 for v in p['values'])
                  and p['wallNs'] >= sum(p['values']) and p['cpuNs'] > 0
                  and p['peakKiB'] > 0, 'Invalid phase')
    for workload, targets in matrix(data.get('native')).items():
        b = data['bundles'][workload]
        for target in targets:
            entry = b[target]
            check(entry['raw'] > 0 and re.fullmatch('[a-f0-9]{64}', entry['digest']), 'Bad bundle')
            if target not in ('kestrel', 'js', 'hono'):
                check(entry['runtime'] == 'SDK 10.0.405 / Mono 10.0.16', 'Unsupported SDK or runtime')
                if target != 'mono':
                    check(entry['package'] == '0.4.0-alpha.2', 'Unexpected package version')
            if target in NATIVE_DIGESTS:
                check(entry['digest'] == NATIVE_DIGESTS[target], 'Unreviewed native bundle')
            if target != 'kestrel':
                check(entry['date'] == '2026-01-01' and entry['flags'] == [
                    'new_module_registry', 'enable_request_signal'], 'Compatibility mismatch')
        check(b['guarded']['digest'] != b['aspnet']['digest'], 'Missing scheduler variant')
    check(set(data['buildNs']) == {'hello-mono', 'hello-aspnet', 'hello-kestrel', 'quote-aspnet',
          'quote-kestrel', 'js-bundling'} and min(data['buildNs'].values()) > 0, 'Bad build times')


def summarize(data):
    validate(data)
    print(data['environment'])
    print('Publish or bundle seconds:', {k: round(v/1e9, 3) for k, v in data['buildNs'].items()})
    for name, targets in matrix(data.get('native')).items():
        print(f"{name}, {data['rounds']} processes per target, {data['count']} serial per process")
        print('target          listen    first  combined     p50     p95     p99    CPU us  vs JS p50   peak MiB   bytes')
        for target in targets:
            rows = [r for r in data['trials'] if r['workload'] == name and r['target'] == target]
            v = [x for r in rows for x in r['serial']['values']]
            if target == 'js':
                baseline = pct(v, 50)
            listen = median(r['listenNs'] for r in rows) / 1e6
            first = median(r['first']['values'][0] for r in rows) / 1e6
            total = median(r['listenNs'] + r['first']['values'][0] for r in rows) / 1e6
            warm = ' '.join(f'{pct(v,p)/1e6:7.3f}' if p == 50 or len(v) >= 100
                            else '      -' for p in [50, 95, 99])
            cpu = sum(r['serial']['cpuNs'] for r in rows) / len(v) / 1e3
            peak = max(r[p]['peakKiB'] for r in rows for p in ('ready','first','warmup','serial'))
            raw = data['bundles'][name][target]['raw']
            print(f'{target:14} {listen:7.2f} {first:8.2f} {total:9.2f} {warm} {cpu:9.2f}'
                  f' {pct(v,50)/baseline:9.2f} {peak/1024:10.2f} {raw:9}')


if __name__ == '__main__':
    summarize(json.loads(Path(sys.argv[1]).read_text()))
