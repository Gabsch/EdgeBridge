"""Measure the SDK default and explicitly selected binary path using one consumer."""
import argparse
import http.client
import json
import os
from pathlib import Path
import platform
import struct
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'benchmarks'))
import run

MODES = ('base64-v1', 'binary-v2')
SIZES = (30, 256, 1024, 4096, 16384, 65536)
CASES = [(route, size) for size in SIZES for route in ('get', 'echo')] + [('get', 262144)]
ROUNDS, COUNT = 4, 25


def configure(bundle, scratch, mode, node):
    scratch.mkdir()
    info = run.prepare(bundle, 'transport', scratch)
    config = scratch / 'bench.capnp'
    text = config.read_text()
    if text.count('modules=[') != 1 or text.count(json.dumps(info['flags'])) != 1:
        raise ValueError('Review the benchmark configuration')
    flags = info['flags'] + (['nodejs_compat'] if node else [])
    text = text.replace(json.dumps(info['flags']), json.dumps(flags))
    option = '' if mode == 'base64-v1' else "bodyTransport:'binary-v2',"
    (scratch / 'driver.mjs').write_text(f"""
import {{createWorker}} from './index.js';
if (!Uint8Array.prototype.toBase64 || !Uint8Array.fromBase64) throw Error('Expected native helpers');
let selected;
const app = createWorker({{{option} onTransportSelected(mode) {{ selected = mode; }} }});
export default {{async fetch(r,e,c) {{
  const response = await app.fetch(r,e,c);
  if (selected !== '{mode}') throw Error('Unexpected transport');
  return response;
}}}};
""")
    config.write_text(text.replace('modules=[', 'modules=[(name="driver.mjs",esModule=embed "driver.mjs"),'))
    return info


def fetch(conn, path, body=None):
    start = run.now()
    conn.request('POST' if body else 'GET', path, body,
                 {'Host': 'sample.invalid', 'Accept-Encoding': 'identity',
                  'Content-Type': 'application/octet-stream'})
    response = conn.getresponse()
    data = response.read()
    elapsed = run.now() - start
    if (response.status != 200 or response.will_close or
            response.getheader('Content-Length') != str(len(data)) or
            response.getheader('Content-Type') != 'application/octet-stream' or
            response.getheader('X-Probe') != 'exact'):
        raise RuntimeError(f'Unexpected HTTP {response.status} or headers for {path}')
    return data, elapsed


def counters(conn):
    allocated, gen2, live, abandoned = struct.unpack('<4q', fetch(conn, '/stats')[0])
    if live or abandoned:
        raise RuntimeError('Response budget failed to drain')
    return allocated, gen2


def measure(conn, pid, route, size):
    path = f'/get/{size}' if route == 'get' else '/echo'
    patterns = [bytes((n + i) % 256 for i in range(256)) for n in range(COUNT)]
    bodies = [(pattern * ((size + 255) // 256))[:size] for pattern in patterns]

    def request(index):
        expected = bodies[index] if route == 'echo' else bodies[0]
        data, elapsed = fetch(conn, path, expected if route == 'echo' else None)
        if data != expected:
            raise RuntimeError('Payload mismatch')
        return elapsed

    for n in range(4):
        request(n)
    first, _ = counters(conn)
    initial, gen2 = counters(conn)
    cpu = run.metrics(pid)['cpuNs']
    times = [request(n) for n in range(COUNT)]
    stop = run.metrics(pid)['cpuNs']
    final, gc = counters(conn)
    return dict(route=route, size=size, ns=times, cpuNs=stop - cpu,
                allocated=final - initial, probe=initial - first, gc2=gc - gen2)


def compare(bundle):
    binary = os.environ.get('WORKERD', 'workerd')
    with tempfile.TemporaryDirectory() as temp:
        dirs = {}
        for node in (False, True):
            for mode in MODES:
                path = Path(temp, f'{mode}-{node}')
                info = configure(bundle, path, mode, node)
                dirs[mode, node] = path
        report = dict(input=info, rounds=ROUNDS, count=COUNT, warmup=4,
                      platform=[platform.system(), platform.machine()],
                      workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
                      trials=[])
        for i in range(ROUNDS):
            first = (i * 3) % len(CASES)
            cases = CASES[first:] + CASES[:first]
            for node in (False, True):
                for mode in MODES[::-1] if (i + node) % 2 else MODES:
                    with run.worker(binary, dirs[mode, node]) as (pid, port, _):
                        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=15)
                        try:
                            counters(conn)
                            counters(conn)
                            for route, size in cases:
                                row = measure(conn, pid, route, size)
                                report['trials'].append(dict(round=i, node=node, mode=mode, **row))
                        finally:
                            conn.close()
                    print(f'Passed round {i + 1}, node={node}, {mode}', file=sys.stderr, flush=True)
        return report


def summarize(report):
    expected = {(i, node, mode, route, size) for i in range(ROUNDS) for node in (False, True)
                for mode in MODES for route, size in CASES}
    rows = report['trials']
    for row in rows:
        key = tuple(row[k] for k in ('round', 'node', 'mode', 'route', 'size'))
        if (key not in expected or len(row['ns']) != COUNT or min(row['ns']) <= 0 or
                row['cpuNs'] <= 0 or row['gc2'] < 0 or not 0 < row['probe'] < row['allocated']):
            raise ValueError('Invalid trial')
        expected.remove(key)
    if expected or report['count'] != COUNT or report['rounds'] != ROUNDS:
        raise ValueError('Incomplete size sweep')
    print('node route bytes mode median/p95(ms) cpu(ms/req) managed(B/req) GC2')
    for node in (False, True):
        for route, size in CASES:
            for mode in MODES:
                group = [r for r in rows if r['node'] == node and r['route'] == route
                         and r['size'] == size and r['mode'] == mode]
                times = sorted(n / 1e6 for r in group for n in r['ns'])
                cpu = sum(r['cpuNs'] for r in group) / len(times) / 1e6
                allocated = sum(r['allocated'] - r['probe'] for r in group) / len(times)
                print(node, route, size, mode, *(round(times[(len(times)*q-1)//100], 3) for q in (50, 95)),
                      round(cpu, 3), round(allocated), sum(r['gc2'] for r in group))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='build directory or stored results')
    parser.add_argument('output', type=Path, nargs='?', help='fresh JSON output file for a new run')
    args = parser.parse_args()
    if args.output:
        if args.output.exists():
            parser.error('Choose a new results file')
        data = compare(args.source)
        summarize(data)
        with args.output.open('x') as out:
            run.save(data, out)
    else:
        summarize(json.loads(args.source.read_text()))
