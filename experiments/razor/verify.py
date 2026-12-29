"""Loopback only. No cookie, form token, key, or generated configuration leaves the fixture."""
import argparse
import base64
import http.client
import json
import os
import re
import secrets
import selectors
import subprocess
import uuid
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlencode

bundle = Path('app/Worker/bin/Release/net10.0/publish/edgebridge')
manifest = json.loads((bundle / 'manifest.json').read_text())
asset = '/_framework/blazor.web.js'
refresh = '/forms/form-that-calls-navigation-manager-refresh'
address = '127.0.0.1'
config = Path('razor.capnp')


def check(condition, name):
    if not condition:
        raise RuntimeError(f'Razor check failed: {name}')


def worker_config(ring, assets):
    modules = []
    if assets:
        modules.extend(['(name="asset.mjs",esModule=embed "asset.mjs")',
                        '(name="blazor.web.js",data=embed "blazor.web.js")'])
    modules.extend(['(name="entry.mjs",esModule=embed "entry.mjs")',
                    '(name="provider.mjs",esModule=embed "provider.mjs")'])
    for item in manifest['files']:
        name = item['name']
        check(re.fullmatch(r'[A-Za-z0-9._-]+', name), 'module name')
        kind = 'wasm' if name.endswith('.wasm') else 'esModule'
        modules.append(f'(name="{name}",{kind}=embed "{bundle}/server/{name}")')
    flags = manifest['compatibilityFlags'] + ['nodejs_compat']
    config.write_text(f'''using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[(name="app",worker=(
      compatibilityDate="{manifest['compatibilityDate']}",compatibilityFlags={json.dumps(flags)},
      bindings=[(name="TEST_RING",text={json.dumps(ring)})],modules=[{','.join(modules)}]))],
      sockets=[(name="app",address="{address}:0",http=(),service="app")]);''')


@contextmanager
def listener(worker, assets=True):
    # Independent throwaway material after both builds. Never run both servers together.
    key = dict(id=str(uuid.uuid4()), material=base64.b64encode(secrets.token_bytes(32)).decode())
    ring = json.dumps(dict(application='RazorProbe', keys=[key]))
    env = os.environ.copy()
    if worker:
        worker_config(ring, assets)
        args = [env['WORKERD'], 'serve', '--control-fd=1', str(config)]
    else:
        env['TEST_RING'] = ring
        args = ['dotnet', 'app/Kestrel/bin/Release/net10.0/Kestrel.dll']
        if not assets:
            args.append('--without-assets')
    with subprocess.Popen(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as host:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(host.stdout, selectors.EVENT_READ)
                check(selector.select(timeout=20), 'start')
                line = host.stdout.readline()
            port = json.loads(line)['port'] if worker else int(line)
            check(type(port) is int and 0 < port < 65536, 'port')
            if worker:
                config.unlink()
            yield port
        finally:
            host.kill()


def request(port, path, status, form=None, cookie=None):
    connection = http.client.HTTPConnection(address, port, timeout=15)
    try:
        headers = {}
        if cookie:
            headers['Cookie'] = cookie
        if form is not None:
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
            connection.request('POST', path, urlencode(form), headers)
        else:
            connection.request('GET', path, headers=headers)
        response = connection.getresponse()
        check(response.status == status, f'{path} expected {status}, received {response.status}')
        return response.read(), response.headers
    finally:
        connection.close()


def http_checks(port):
    stamps = set()
    pages = []

    def greet(name, *, form=None, cookie=None):
        body, headers = request(port, '/greet/' + name, 200, form, cookie)
        check(headers.get_content_type() == 'text/html', 'page MIME type')
        page = body.decode('utf-8')
        stamp = re.search(r'data-shell="([a-f0-9-]{36})"', page)[1]
        check(stamp not in stamps and f'data-page="{stamp}">Hello {name}</p>' in page, 'scoped DI')
        stamps.add(stamp)
        check('<h1>Razor probe</h1>' in page and 'name="_handler" value="greet"' in page, 'layout and form')
        check(f'<script src="{asset[1:]}"></script>' in page, 'client source')
        token = re.search(r'name="__RequestVerificationToken" value="([^"]+)"', page)[1]
        pages.append(page.replace(stamp, 'GUID').replace(token, 'TOKEN'))
        return headers, token

    first, token = greet('Ada')
    second, _ = greet('Bob')
    cookie = first['Set-Cookie'].split(';')[0]
    other = second['Set-Cookie'].split(';')[0]
    check(cookie != other, 'distinct antiforgery cookies')
    form = {'_handler': 'greet', '__RequestVerificationToken': token, 'Word': '<C#>'}
    greet('Ada', form=form, cookie=cookie)
    check('<output>Ada says &lt;C#&gt;</output>' in pages[-1], 'form binding and encoding')
    for bad_form, credential in [(form, None), (form, other), (dict(_handler='greet', Word='hello'), cookie)]:
        request(port, '/greet/Ada', 400, bad_form, credential)
    request(port, '/missing', 404)
    request(port, '/_framework/dotnet.js', 404)
    body, headers = request(port, asset, 200)
    check(headers.get_content_type() in ('text/javascript', 'application/javascript'), 'script MIME type')
    check(body == Path('blazor.web.js').read_bytes(), 'Microsoft script bytes')
    counter, _ = request(port, '/static-counter', 200)
    check(b'Current count: 0' in counter and b'id="counter"' in counter, 'upstream counter SSR')
    pages.append(re.sub(r'data-shell="[a-f0-9-]{36}"', 'data-shell="GUID"', counter.decode()))
    form_page, _ = request(port, refresh, 200)
    check(b'id="submit-button"' in form_page and b'id="method">GET<' in form_page, 'upstream refresh form')
    greet('Recovery')
    return pages


def browser_checks(port):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv('RAZOR_CHROMIUM'))
        page = browser.new_page()
        page.set_default_timeout(10000)
        origin = f'http://{address}:{port}'
        paths, errors, sockets = [], [], []
        allowed = {origin + path for path in ('/static-counter', asset, '/greet/Ada', refresh)}

        def restrict(route):
            paths.append(route.request.url)
            if route.request.url in allowed:
                route.continue_()
            else:
                route.abort()

        page.route('**/*', restrict)
        page.on('pageerror', lambda _: errors.append(True))
        page.on('websocket', lambda _: sockets.append(True))
        page.goto(origin + '/static-counter')
        page.wait_for_function('typeof window.Blazor === "object"')
        before = len(paths)
        page.locator('#counter').click()
        check('Current count: 0' in page.locator('body').inner_text() and len(paths) == before,
              'static counter should remain inert')
        page.goto(origin + '/greet/Ada')
        page.locator('input[name=Word]').fill('<C#>')
        with page.expect_response(lambda r: r.request.method == 'POST') as submission:
            page.get_by_role('button', name='Greet').click()
        check(submission.value.status == 200 and page.locator('output').inner_text() == 'Ada says <C#>',
              'SSR postback')
        # Repeat the core assertions of Microsoft's NoInteractivityTest with Playwright.
        page.goto(origin + refresh)
        guid = page.locator('#guid').inner_text()
        with page.expect_response(lambda r: r.request.method == 'POST') as submission:
            page.locator('#submit-button').click()
        check(submission.value.status == 302, 'upstream refresh redirect')
        page.wait_for_function('previous => document.getElementById("guid")?.innerText !== previous', arg=guid)
        check(page.locator('#guid').inner_text() != guid and page.locator('#method').inner_text() == 'GET',
              'upstream refresh GET')
        check(not errors and not sockets and set(paths) == allowed,
              'unexpected browser error, asset, or transport')
        print(f'Playwright Chromium {browser.version} passed with only SSR pages and blazor.web.js')
        browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--browser', action='store_true')
    args = parser.parse_args()
    check(not any('Kestrel' in name for name in manifest['assemblies']), 'no Kestrel Worker dependency')
    print(f"SDK modules only: {manifest['raw']} bytes raw, {manifest['gzipSum']} bytes summed gzip")
    results = []
    for worker in (False, True):
        with listener(worker, assets=False) as port:
            body, _ = request(port, '/greet/Ada', 200)
            check(asset[1:].encode() in body, 'control references script')
            request(port, asset, 404)
        with listener(worker) as port:
            results.append(http_checks(port))
            print(('workerd' if worker else 'Kestrel') + ' passed routing, layout, scopes, forms, CSRF, counter and assets')
            if args.browser:
                browser_checks(port)
    check(results[0] == results[1], 'normalized HTML parity')
    print('Matched both hosts after normalizing only scoped IDs and antiforgery tokens.')
