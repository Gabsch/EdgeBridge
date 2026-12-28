"""Offline negative controls for response validation, sample counts and target identity."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import hosted
import report
import run
import scheduler
import timers


class Controls(unittest.TestCase):
    def test_scheduler_input_identity(self):
        greeting = json.loads((scheduler.results / 'guarded-hello.json').read_text())
        greeting['stock'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'Different ASP.NET Core input bundle'):
            scheduler.greeting(greeting)
        orders = json.loads((scheduler.results / 'orders-scheduling.json').read_text())
        orders['sha256']['dispatch.mjs'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'Different orders input modules'):
            scheduler.orders(orders)

    def test_disposable_scheduler_controls(self):
        source = Path(__file__).resolve().parents[1] / 'src/EdgeBridge.Runtime.Mono'
        original = (source / 'dispatch.mjs').read_text()
        with tempfile.TemporaryDirectory() as temp:
            for name in ('stock', 'checkpoint', 'immediate', 'guarded'):
                root = Path(temp) / name
                root.mkdir()
                code = timers.policy(original, name)
                self.assertEqual(code == original, name == 'stock')
                (root / 'dispatch.mjs').write_text(code)
                (root / 'startup.mjs').write_bytes((source / 'startup.mjs').read_bytes())
                timers.check_cancellation(root, name)

    def test_wire(self):
        async def receive(body):
            reader = asyncio.StreamReader()
            reader.feed_data(b'HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n'
                             b'Content-Length: 30\r\n\r\n' + body)
            reader.feed_eof()
            return await run.response(reader, run.request(0)[1], run.now())

        self.assertIsInstance(asyncio.run(receive(run.request(0)[1])), int)
        self.assertEqual(asyncio.run(receive(run.request(1)[1])), 'body')
        self.assertEqual(asyncio.run(receive(b'')), 'IncompleteReadError')

    def test_wrong_profile(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / 'js').mkdir()
            (path / 'js/manifest.json').write_text('{"mode":"consumer"}')
            with self.assertRaisesRegex(ValueError, 'Wrong workload'):
                run.prepare(path, 'js', path)

    def test_incomplete(self):
        data = json.loads((Path(__file__).parent / 'results/local.json').read_text())
        data['trials'][-1]['waves']['values'].pop()
        with self.assertRaisesRegex(ValueError, 'sample count'):
            report.local(data)

    def test_hosted(self):
        head = (f'HTTP/2 200\r\nX-EdgeBridge-Revision: {hosted.REVISION}\r\n'
                'Content-Type: application/json; charset=utf-8\r\nX-Probe-Scope: 1\r\n'
                'X-Sample-Scope: 1\r\nX-Probe-Disposals: 1\r\n\r\n')
        response = (head + '{"input":"ab","output":"BA","scope":1}').encode()
        self.assertIsNone(hosted.validate(response, 'ab'))
        self.assertEqual(hosted.validate(response.replace(b'Disposals: 1', b'Disposals: 2'), 'ab'),
                         'disposal')
        self.assertEqual(hosted.validate(response, 'cd'), 'body')
        with patch.object(hosted, 'REVISION', 'different'):
            self.assertEqual(hosted.validate(response, 'ab'), 'revision')


if __name__ == '__main__':
    unittest.main()
