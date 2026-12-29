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
suite = sys.argv[1]
case_count = {'routing': 13, 'authorization': 2, 'hosts': 10}[suite]
auth_class = 'AuthSamples.FunctionalTests.CustomAuthorizationFailureResponseTests.'
auth_cases = {
    auth_class + 'SampleGetWithCustomPolicyWithCustomForbiddenMessage_Returns403WithCustomMessage',
    auth_class + 'SampleGetWithCustomPolicy_Returns404WithCustomMessage',
}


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


def run(label, port=None, cases=None, control=None):
    results = Path('results') / label
    project = 'Original' if port is None else 'External'
    env = {**os.environ, 'ROUTING_TEST_PORT': str(port or 0)}
    result = sp.run(['dotnet', 'test', project, '-c', 'Release', '--no-build',
                     '--logger', 'trx;LogFileName=run.trx', '--results-directory', str(results)],
                    env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=60)
    root = ET.parse(results / 'run.trx')
    rows = root.findall('./{*}Results/{*}UnitTestResult')
    names = {row.attrib['testName'] for row in rows}
    require(len(rows) == len(names) == case_count)
    if suite == 'routing':
        require(all('MapFallbackTest.Get_' in name for name in names))
    elif suite == 'hosts':
        require(all('HostMatchingTests.Get_' in name for name in names))
    else:
        require(names == auth_cases)
    require(cases is None or names == cases)
    expected = 'Failed' if control else 'Passed'
    mismatches = [row.attrib['testName'] for row in rows if row.attrib['outcome'] != expected]
    if mismatches:
        print(label, 'unexpected outcomes:', ', '.join(mismatches), file=sys.stderr)
    require(result.returncode == int(control is not None) and not mismatches)
    if control:
        require(control.hits == len(rows))
        if suite == 'hosts':
            # A catch-all can succeed even if a port or the entire Host field
            # was lost. Compare all ten wire authorities with the theory data.
            expected_hosts = {re.search(r'baseAddress: "http://([^"]+)"', name)[1] for name in names}
            require(len(expected_hosts) == case_count and control.authorities == expected_hosts)
        for row in rows:
            error = row.findtext('./{*}Output/{*}ErrorInfo/{*}Message', '')
            require(re.search(control.failure, error))
    print(json.dumps({'suite': suite, 'target': label, 'cases': len(rows),
                      'expected': expected, 'matched': len(rows)}), flush=True)
    return names


class WrongServer(BaseHTTPRequestHandler):
    hits = 0
    authorities = set()
    failure = r'Actual:\s+418$'

    def status(self):
        return 418

    def do_GET(self):
        type(self).hits += 1
        if self.path == '/api/DomainWildcard' and len(self.headers.get_all('Host', [])) == 1:
            type(self).authorities.add(self.headers['Host'])
        self.send_response(self.status())
        self.end_headers()

    def log_message(self, *args):
        pass


class MissingMessage(WrongServer):
    hits = 0
    failure = r'Expected:\s+"Some info about the error"\s+Actual:\s+""$'

    def status(self):
        return {
            '/api/Sample/customPolicyWithCustomForbiddenMessage': 403,
            '/api/Sample/customPolicy': 404,
        }.get(self.path, 418)


class MissingMatch(WrongServer):
    hits = 0
    authorities = set()
    failure = r'Expected:\s+"[^"]+"\s+Actual:\s+""$'

    def status(self):
        return 200


def negative(label, handler, cases):
    with HTTPServer((address, 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            run(label, server.server_port, cases, control=handler)
        finally:
            server.shutdown()
            thread.join()


def main():
    cases = run('WebApplicationFactory' if suite == 'authorization' else 'TestServer')
    # Catch accidental reuse of the in-memory fixture for external targets.
    negative('NegativeControl', WrongServer, cases)
    if suite == 'authorization':
        # The right status alone could be a 404 for a missing controller.
        negative('MissingMessage', MissingMessage, cases)
    if suite == 'hosts':
        negative('MissingMatch', MissingMatch, cases)
    flags = manifest['compatibilityFlags']
    for label, config in [('Kestrel', None), ('workerd', flags), ('workerd-node', flags + ['nodejs_compat'])]:
        with listener(config) as port:
            run(label, port, cases)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Upstream verification failed:', suite, type(error).__name__, file=sys.stderr)
        sys.exit(1)
