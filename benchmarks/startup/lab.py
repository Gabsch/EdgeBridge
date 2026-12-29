"""Measure the original Lab, splitting the paths with real requests. Linux only."""
import argparse
import hashlib
import http.client
import itertools
import json
import math
import os
import platform
import re
import subprocess
import tempfile
from pathlib import Path
from statistics import median
from uuid import UUID

from sdk import CLOCKS, delta, point, run

PATHS = dict(first='/verify?q=Edge37', sync='/sync?q=Edge37', asyncCall='/async?q=Edge37',
             miss='/api/missing', hit='/api/probe/Edge37', second='/verify?q=Worker92')
ARMS = dict(pair=['first', 'second'], split=['sync', 'asyncCall', 'hit', 'second'],
            prime=['sync', 'asyncCall', 'miss', 'hit', 'second'])
ORDERS = list(itertools.permutations(ARMS))
NAMES = ['index.js', 'page.js', 'mono.wasm', 'loader.js', 'native.js', 'runtime.js', 'assemblies.js']


def prepare(root, scratch):
    manifest = json.loads((root / 'manifest.json').read_text())
    if [m['name'] for m in manifest['files']] != NAMES:
        raise ValueError('Expected the seven original Lab modules in manifest order')
    entries, hashes = [], {}
    for item in manifest['files']:
        name = item['name']
        content = (root / 'dist' / 'server' / name).read_bytes()
        hashes[name] = hashlib.sha256(content).hexdigest()
        if len(content) != item['bytes'] or hashes[name] != item['sha256']:
            raise ValueError('Lab bundle changed')
        (scratch / name).write_bytes(content)
        kind = 'wasm' if name.endswith('.wasm') else 'esModule'
        entries.append(f'(name="{name}",{kind}=embed "{name}")')
    (scratch / 'bench.capnp').write_text(f'''using W = import "/workerd/workerd.capnp";
const config :W.Config = (services=[(name="app",worker=(
  compatibilityDate="2026-01-01",compatibilityFlags=[],modules=[{",".join(entries)}]))],
  sockets=[(name="http",address="127.0.0.1:0",http=(),service="app")]);''')
    return hashes


def check(key, primed, response, data, assembly):
    if response.status != (404 if key == 'miss' else 200):
        raise ValueError(f"{key} HTTP {response.status}")
    if key in ['miss', 'hit']:
        scope = 1 + int(primed and key == 'hit')
        if (response.getheader('X-Probe-Scope') != str(scope) or
                response.getheader('X-Probe-Disposals') != '1'):
            raise ValueError('Scope or disposal mismatch')
        if key == 'miss':
            if data:
                raise ValueError('Expected an empty 404')
        elif json.loads(data) != dict(input='Edge37', output='773EGDE', scope=scope):
            raise ValueError('Unexpected matched body')
        return assembly

    body = json.loads(data)
    assembly = assembly or str(UUID(body['assemblyId']))
    second = key == 'second'
    name, output = ('Worker92', '29REKROW') if second else ('Edge37', '73EGDE')
    expected = dict(framework='.NET 10.0.16', rid='browser-wasm', architecture='Wasm',
                    assemblyId=assembly, input=name, output=output, seq=4 if second else 1)
    if key in ['first', 'second']:
        expected.update(asyncOutput='7' + output, route=dict(input=name, output='7' + output,
                        status=200, scope=2 + int(primed) if second else 1, disposals=1))
    else:
        expected['asyncTest'] = key == 'asyncCall'
        if expected['asyncTest']:
            expected.update(seq=2, output='7' + output)
    if body != expected:
        raise ValueError(f'Unexpected {key} response')
    return assembly


def measure(root, blocks):
    binary = os.environ.get('WORKERD', 'workerd')
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp)
        rows = []
        report = dict(schema=1, blocks=blocks, clocks=CLOCKS, modules=prepare(root, path),
                      compatibilityDate='2026-01-01', flags=[], paths=PATHS,
                      workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
                      system=platform.system(), machine=platform.machine(),
                      python=platform.python_version(), affinity=len(os.sched_getaffinity(0)),
                      trials=rows)
        assembly = None
        for block in range(blocks):
            for arm in ORDERS[block % len(ORDERS)]:
                with run.worker(binary, path) as (pid, port, listen):
                    row = dict(block=block, arm=arm, listenNs=listen,
                               readyCpuNs=run.metrics(pid)['cpuNs'], requests={})
                    client = http.client.HTTPConnection('127.0.0.1', port, timeout=run.TIMEOUT)
                    try:
                        client.connect()
                        for key in ARMS[arm]:
                            start = point(pid)
                            client.request('GET', PATHS[key])
                            response = client.getresponse()
                            data = response.read()
                            end = point(pid)
                            assembly = check(key, arm == 'prime', response, data, assembly)
                            row['requests'][key] = delta(start, end)
                    finally:
                        client.close()
                    rows.append(row)
        report['assemblyId'] = assembly
        return report


def validate(report):
    if (report['schema'] != 1 or report['compatibilityDate'] != '2026-01-01' or report['flags']
            or list(report['modules']) != NAMES
            or not all(re.fullmatch('[a-f0-9]{64}', digest) for digest in report['modules'].values())
            or str(UUID(report['assemblyId'])) != report['assemblyId']):
        raise ValueError('Invalid Lab metadata')
    blocks = report['blocks']
    rows = report['trials']
    if type(blocks) is not int or blocks < 1 or len(rows) != blocks * len(ARMS):
        raise ValueError('Incomplete blocks')
    expected = [(i, arm) for i in range(blocks) for arm in ORDERS[i % len(ORDERS)]]
    if (report['clocks'] != CLOCKS or report['paths'] != PATHS or
            [(r['block'], r['arm']) for r in rows] != expected):
        raise ValueError('Missing or unordered trials')
    for row in rows:
        if any(type(n) is not int or n <= 0 for n in (row['listenNs'], row['readyCpuNs'])):
            raise ValueError('Invalid process startup')
        requests = row['requests']
        if list(requests) != ARMS[row['arm']] or any(
                len(d) != len(CLOCKS) or any(type(n) is not int or n <= 0 for n in d)
                for d in requests.values()):
            raise ValueError('Invalid measurements')


def summarize(report):
    validate(report)
    blocks = report['blocks']
    rows = report['trials']
    print('Median process startup through listen, wall and CPU ms',
          *(round(median(r[k] for r in rows) / 1e6, 2) for k in ['listenNs', 'readyCpuNs']))
    print('Arm, request, p50/p95 ms for wall, CPU, leader')
    for arm, keys in ARMS.items():
        subset = [r['requests'] for r in rows if r['arm'] == arm]
        for key in keys:
            cells = []
            for axis in range(3):
                values = sorted(r[key][axis] / 1e6 for r in subset)
                cells.append(f'{median(values):.2f}/{values[math.ceil(.95 * blocks)-1]:.2f}')
            print(arm, key, *cells)
        if arm != 'pair':
            for i, clock in enumerate(CLOCKS[:2]):
                largest = [max(keys, key=lambda k: r[k][i]) for r in subset]
                print(clock, 'largest counts', {k: largest.count(k) for k in keys})

    split, prime = [[r['requests'] for r in rows if r['arm'] == arm] for arm in ['split', 'prime']]
    for i, clock in enumerate(CLOCKS[:2]):
        saved = [(a['hit'][i] - b['hit'][i]) / 1e6 for a, b in zip(split, prime, strict=True)]
        extra = [b['miss'][i] / 1e6 - d for b, d in zip(prime, saved, strict=True)]
        print(clock, f'primed hit lower in {sum(v>0 for v in saved)}/{blocks} blocks, '
              f'median decrease {median(saved):.2f} ms, '
              f'median change including 404 {median(extra):+.2f} ms')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='Built runtime directory or saved JSON')
    parser.add_argument('output', type=Path, nargs='?')
    parser.add_argument('--blocks', type=int, default=18)
    args = parser.parse_args()
    if args.output is None:
        summarize(json.loads(args.input.read_text()))
    elif args.blocks < 1 or args.output.exists():
        parser.error('Supply a positive block count and a new output file')
    else:
        report = measure(args.input, args.blocks)
        summarize(report)
        with args.output.open('x') as out:
            run.save(report, out)
