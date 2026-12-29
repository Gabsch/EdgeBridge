"""Loopback calibration on Linux x64. No provider data or timing thresholds."""
import argparse
import gzip
import hashlib
import http.client
import json
import os
import platform
import re
import select
import shutil
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT.parents[1] / 'benchmarks'))
from run import TIMEOUT, WARMUP, WIDTH, metrics, now, prepare, save, worker
sys.path.pop(0)

MATRIX = {
    'hello': ('js', 'hono', 'mono', 'kestrel', 'aspnet', 'guarded'),
    'quote': ('js', 'hono', 'kestrel', 'aspnet', 'guarded'),
}
# Check reviewed greeting artifacts by the full manifest-order module digests.
# This is an additional check on the opt-in AOT build, not a way to import
# arbitrary Wasm into the SDK loader.
NATIVE_DIGESTS = {
    'relink': '4fb173f3fb4459a9827f55ab77c8f1650d224735fe7d983b2288636487a3c40d',
    'relink-guarded': '7670dd813d941fd6fc6a9b9acc1cf9da7de948bfca4cfb1a12c5827302316ac7',
    'aot': '767479c44711ec71f156e229f1eb2f06b9c047f27697fb1ff9941be67011897a',
    'aot-guarded': '35451d6a32184b27e6237d77fdfb5bf20e5a9926fe8d5b9a29a38193b1ce3de7',
}
TYPE = 'application/json; charset=utf-8'


def matrix(native):
    if native:
        return {'hello': (*MATRIX['hello'], *NATIVE_DIGESTS)}
    return MATRIX


def order(index, native):
    choices = matrix(native)
    workloads = list(choices)
    for name in workloads[::-1] if index % 2 else workloads:
        targets = choices[name]
        offset = index % len(targets)
        for target in targets[offset:] + targets[:offset]:
            yield name, target


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def entry(path, replacement):
    # Recalculate manifest over the bytes actually served in a disposable copy.
    manifest = path / 'manifest.json'
    data = json.loads(manifest.read_text())
    first = data['files'][0]
    check(first['name'] == 'index.js' and
          first['sha256'] == digest((path / 'server/index.js').read_bytes()), 'Entry mismatch')
    first.update(bytes=len(replacement), gzip=len(gzip.compress(replacement)),
                 sha256=digest(replacement))
    data.update(raw=sum(f['bytes'] for f in data['files']),
                gzipSum=sum(f['gzip'] for f in data['files']))
    (path / 'server/index.js').write_bytes(replacement)
    manifest.write_text(json.dumps(data))


def stage(build, root, native):
    bundles = {}
    for name, targets in matrix(native).items():
        bundles[name] = {}
        for target in targets:
            path = root / name / target
            if target == 'kestrel':
                shutil.copytree(build / name / target, path)
                files = sorted(p for p in path.iterdir() if p.is_file())
                bundles[name][target] = dict(raw=sum(p.stat().st_size for p in files),
                    digest=digest(''.join(p.name + '\0' + digest(p.read_bytes()) for p in files).encode()))
                continue
            path.mkdir(parents=True)
            source, mode = build / name, target
            profile = target.removesuffix('-guarded')
            guarded = target == 'guarded' or target.endswith('-guarded')
            if target == 'hono' or (name, target) == ('quote', 'js'):
                source, mode = path / 'copy', 'js'
                shutil.copytree(build / 'hello/js', source / mode)
                entry(source / mode, (build / f'{name}-{target}.js').read_bytes())
            elif profile in NATIVE_DIGESTS or guarded:
                source, mode = path / 'copy', 'aspnet'
                original = native / profile if profile in NATIVE_DIGESTS else build / name / mode
                shutil.copytree(original, source / mode)
            if guarded:
                code = (source / mode / 'server/index.js').read_bytes()
                check(code.count(b'export default createWorker();') == 1, 'Unexpected SDK entry')
                entry(source / mode, code.replace(b'export default createWorker();',
                                                  b'export default createWorker({guardedDispatch: true});'))
            bundles[name][target] = prepare(source, mode, path)
            b = bundles[name][target]
            check(b['date'] == '2026-01-01' and b['flags'] == [
                'new_module_registry', 'enable_request_signal'], 'Compatibility mismatch')
            if mode != 'js':
                check(b['runtime'] == 'SDK 10.0.405 / Mono 10.0.16', 'Unsupported SDK or runtime')
            if mode == 'aspnet':
                check(b['package'] == '0.4.0-alpha.2', 'Unexpected package version')
            if profile in NATIVE_DIGESTS:
                check(b['digest'] == NATIVE_DIGESTS[target], 'Unreviewed native bundle')
                control = root / name / ('guarded' if guarded else 'aspnet')
                for filename in ['index.js', 'worker-host.mjs', 'dispatch.mjs', 'http.mjs',
                                 'mono-wakes.mjs', 'startup.mjs']:
                    check((path / filename).read_bytes() == (control / filename).read_bytes(),
                          'Changed adapter module')
            elif mode != 'js':
                check((path / 'mono.wasm').read_bytes() == (root / 'hello/mono/mono.wasm').read_bytes(),
                      'Different Mono runtimes')
    return bundles


@contextmanager
def kestrel(path):
    env = {'PATH': os.environ['PATH'], 'ASPNETCORE_URLS': 'http://127.0.0.1:0',
           'Logging__LogLevel__Default': 'Warning',
           'Logging__LogLevel__Microsoft.Hosting.Lifetime': 'Information'}
    # New process and dynamic loopback listener just like the workerd control.
    start = now()
    with subprocess.Popen(['dotnet', 'Kestrel.dll'], cwd=path, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        try:
            log = b''
            while not (match := re.search(rb'Now listening on: http://127\.0\.0\.1:(\d+)\s', log)):
                left = TIMEOUT - (now() - start) / 1e9
                if left <= 0 or not select.select([proc.stdout], [], [], left)[0]:
                    raise TimeoutError('No Kestrel listener')
                chunk = os.read(proc.stdout.fileno(), 4096)
                check(bool(chunk), 'Kestrel exited before listen')
                log += chunk
            yield proc.pid, int(match[1]), now() - start
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


def case(name, i):
    key = f'Case{i:06d}'
    if name == 'hello':
        return 'GET', '/hello/' + key, None, {}, f'{{"message":"Hello {key}"}}'.encode()
    qty, price = i % 9 + 1, 200 + i % 71
    trace = f'abc{i:06d}'
    body = f'{{"quantity":{qty},"unitPrice":{price}}}'.encode()
    expected = f'{{"sku":"{key}","trace":"{trace}","total":{qty*price}}}'.encode()
    return 'POST', '/quote/' + key, body, {'Content-Type': 'application/json', 'X-Trace': trace}, expected


def send(connection, spec):
    method, path, body, headers, _ = spec
    connection.request(method, path, body, {'Host': 'sample.invalid', **headers})


def receive(connection, spec, status=200):
    response = connection.getresponse()
    body = response.read()
    end = now()
    check(response.status == status and not response.will_close,
          f'{spec[1]} expected {status}, got {response.status}, closing={response.will_close}')
    if status == 200:
        check(response.getheader('content-type') == TYPE, 'Content type mismatch')
        check(body == spec[-1], f'Response mismatch on {spec[1]}')
        if 'X-Trace' in spec[3]:
            check(response.getheader('x-trace') == spec[3]['X-Trace'], 'Trace mismatch')
    return end


def controls(port, lane, name, measured):
    # Deliberately untimed overlap. Issue the whole wave before draining it.
    sockets = [lane]
    try:
        for i in range(WIDTH - 1):
            sockets.append(http.client.HTTPConnection('127.0.0.1', port, timeout=TIMEOUT))
            sockets[-1].connect()
        cases = [case(name, measured + i) for i in range(WIDTH)]
        for conn, spec in zip(sockets, cases):
            send(conn, spec)
        for conn, spec in zip(sockets, cases):
            receive(conn, spec)
    finally:
        for conn in sockets[1:]:
            conn.close()

    missing = 'GET', '/missing', None, {}, None
    send(lane, missing)
    receive(lane, missing, 404)
    if name == 'quote':
        method, path, body, headers, _ = cases[0]
        for bad in [(method, path, body, {'Content-Type': 'application/json'}, None),
                    (method, path, b'{', headers, None)]:
            send(lane, bad)
            receive(lane, bad, 400)
    good = case(name, measured + WIDTH)
    send(lane, good)
    receive(lane, good)
    if name == 'quote':
        n = measured + WIDTH + 3
        counts = 'GET', '/counts', None, {}, f'{{"opened":{n},"disposed":{n}}}'.encode()
        send(lane, counts)
        receive(lane, counts)
        return n
    return 0


def trial(path, binary, name, target, count):
    service = kestrel(path) if target == 'kestrel' else worker(binary, path)
    with service as (pid, port, listen):
        row = dict(listenNs=listen, ready=metrics(pid))
        lane = http.client.HTTPConnection('127.0.0.1', port, timeout=TIMEOUT)
        try:
            lane.connect()
            index = 0
            for phase, size in [('first', 1), ('warmup', WARMUP), ('serial', count)]:
                cases = [case(name, i) for i in range(index, index + size)]
                values = []
                base = metrics(pid)['cpuNs']
                begin = now()
                for spec in cases:
                    start = now()
                    send(lane, spec)
                    values.append(receive(lane, spec) - start)
                end = now()
                data = metrics(pid)
                data['cpuNs'] -= base
                row[phase] = dict(wallNs=end - begin, values=values, **data)
                index += size
            row['disposed'] = controls(port, lane, name, index)
            return row
        finally:
            lane.close()


def run(args):
    binary = os.environ.get('WORKERD', 'workerd')
    check(args.rounds > 0 and args.count > 0, 'Nonpositive run size')
    timings = {}
    for line in (args.build / 'build-ns.jsonl').read_text().splitlines():
        timings.update(json.loads(line))
    packages = json.loads((KIT / 'package-lock.json').read_text())['packages']['']['dependencies']
    env = dict(os=platform.freedesktop_os_release()['PRETTY_NAME'], arch=platform.machine(),
               python=platform.python_version(), node=subprocess.check_output(
                   ['node', '--version'], text=True).strip(), packages=packages,
               workerd=subprocess.check_output([binary, '--version'], text=True).splitlines(),
               frameworks=[s.split(' [')[0] for s in subprocess.check_output(
                   ['dotnet', '--list-runtimes'], text=True).splitlines()],
               affinity=len(os.sched_getaffinity(0)))
    with tempfile.TemporaryDirectory() as temp, args.out.open('x') as out:
        root = Path(temp)
        report = dict(schema=1, environment=env, rounds=args.rounds, count=args.count,
                      buildNs=timings, bundles=stage(args.build, root, args.native), trials=[])
        if args.native:
            report['native'] = True
        try:
            for index in range(args.rounds):
                for name, target in order(index, args.native):
                    print(index, name, target, flush=True)
                    row = trial(root / name / target, binary, name, target, args.count)
                    report['trials'].append(dict(round=index, workload=name, target=target, **row))
        finally:
            save(report, out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('build', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--rounds', type=int, default=6)
    parser.add_argument('--count', type=int, default=256)
    parser.add_argument('--native', type=Path, help='Additional reviewed mono-aot/greeting.sh outputs')
    run(parser.parse_args())
