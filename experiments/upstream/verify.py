"""Run the pinned xUnit class through real HTTP listeners. Only emit aggregate results."""
import json
import os
import re
import selectors
import subprocess as sp
import sys
import threading
import xml.etree.ElementTree as ET
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

bundle = Path('Worker/bin/Release/net10.0/publish/edgebridge')
manifest = json.loads((bundle / 'manifest.json').read_text())
address = '127.0.0.1'


def require(value):
    if not value:
        raise RuntimeError('Unexpected test result')


def configure(flags):
    modules = []
    for item in manifest['files']:
        name = item['name']
        require(re.fullmatch(r'[A-Za-z0-9._-]+', name))
        kind = 'wasm' if name.endswith('.wasm') else 'esModule'
        modules.append(f'(name="{name}",{kind}=embed "{bundle}/server/{name}")')
    Path('routing.capnp').write_text(f'''using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[(name="app",worker=(
      compatibilityDate="{manifest['compatibilityDate']}",compatibilityFlags={json.dumps(flags)},
      modules=[{','.join(modules)}]))],
      sockets=[(name="app",address="{address}:0",http=(),service="app")]);''')


@contextmanager
def listener(flags):
    args = ['dotnet', 'Kestrel/bin/Release/net10.0/Kestrel.dll']
    if flags is not None:
        configure(flags)
        args = [os.environ['WORKERD'], 'serve', '--control-fd=1', 'routing.capnp']
    with sp.Popen(args, stdout=sp.PIPE, stderr=sp.DEVNULL, text=True) as host:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(host.stdout, selectors.EVENT_READ)
                require(selector.select(timeout=20))
                line = host.stdout.readline()
            port = int(line) if flags is None else json.loads(line)['port']
            require(isinstance(port, int) and 0 < port < 65536)
            yield port
        finally:
            host.kill()


def run(label, port=None, cases=None, control=False):
    results = Path('results') / label
    project = 'Original' if port is None else 'External'
    env = {**os.environ, 'ROUTING_TEST_PORT': str(port or 0)}
    result = sp.run(['dotnet', 'test', project, '-c', 'Release', '--no-build',
                     '--logger', 'trx;LogFileName=run.trx', '--results-directory', str(results)],
                    env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=60)
    root = ET.parse(results / 'run.trx')
    rows = root.findall('./{*}Results/{*}UnitTestResult')
    names = {row.attrib['testName'] for row in rows}
    require(len(rows) == len(names) == 13)
    require(all('MapFallbackTest.Get_' in name for name in names))
    require(cases is None or names == cases)
    expected = 'Failed' if control else 'Passed'
    require(result.returncode == int(control) and all(row.attrib['outcome'] == expected for row in rows))
    if control:
        require(WrongServer.hits == len(rows))
        for row in rows:
            error = row.findtext('./{*}Output/{*}ErrorInfo/{*}Message', '')
            require(re.search(r'Actual:\s+418$', error))
    print(json.dumps({'target': label, 'cases': len(rows), 'expected': expected, 'matched': len(rows)}), flush=True)
    return names


class WrongServer(BaseHTTPRequestHandler):
    hits = 0

    def do_GET(self):
        type(self).hits += 1
        self.send_response(418)
        self.end_headers()

    def log_message(self, *args):
        pass


def main():
    cases = run('TestServer')
    # Catch accidental reuse of the in-memory fixture for external targets.
    with HTTPServer((address, 0), WrongServer) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            run('NegativeControl', server.server_port, cases, control=True)
        finally:
            server.shutdown()
            thread.join()
    flags = manifest['compatibilityFlags']
    for label, config in [('Kestrel', None), ('workerd', flags), ('workerd-node', flags + ['nodejs_compat'])]:
        with listener(config) as port:
            run(label, port, cases)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Routing verification failed:', type(error).__name__, file=sys.stderr)
        sys.exit(1)
