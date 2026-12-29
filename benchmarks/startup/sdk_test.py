"""Offline controls for the startup diagnostic. No SDK build or Worker needed."""
import json
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import host
import lab
import sdk


class Controls(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name('sdk.json').read_text())
        self.rows = self.data['trials']
        sdk.validate(self.data)

    def test_patch(self):
        source = (Path(__file__).resolve().parents[2] / 'src/EdgeBridge.Cloudflare/index.js').read_text()
        marked = sdk.instrument(source)
        self.assertEqual(re.findall(r"await checkpoint\('([^']+)'\)", marked), sdk.MARKS)
        for bad in (source.replace("stage = 'mono';", ''), source + 'channel.bind(host);'):
            with self.assertRaisesRegex(ValueError, 'exactly one'):
                sdk.instrument(bad)

    def test_pair_order(self):
        self.rows[2], self.rows[3] = self.rows[3], self.rows[2]
        with self.assertRaisesRegex(ValueError, 'order'):
            sdk.validate(self.data)

    def test_missing_control(self):
        self.rows[1]['parts'].pop('noop')
        with self.assertRaisesRegex(ValueError, 'stage'):
            sdk.validate(self.data)

    def test_cpu_mismatch(self):
        self.rows[1]['parts']['exports'][1] += 1
        with self.assertRaisesRegex(ValueError, 'reconcile'):
            sdk.validate(self.data)

    def test_failed_second(self):
        self.rows[0]['second'][0] = 0
        with self.assertRaisesRegex(ValueError, 'sample'):
            sdk.validate(self.data)

    def test_wrong_transport(self):
        self.data['transport'] = 'binary-v2'
        with self.assertRaisesRegex(ValueError, 'report'):
            sdk.validate(self.data)


class ManagedMarkers(unittest.TestCase):
    def test_patch(self):
        source = (host.ROOT / 'src/EdgeBridge.Runtime.Mono/WorkerHost.cs').read_text()
        self.assertEqual(re.findall(r'await Checkpoint\("([^"]+)"\)', host.instrument(source)), sdk.HOST)
        with self.assertRaisesRegex(ValueError, 'exactly one'):
            host.instrument(source.replace('await app.StartAsync();', ''))

    def test_module_drift(self):
        with tempfile.TemporaryDirectory() as temp:
            stock, marked = Path(temp)/'stock', Path(temp)/'marked'
            stock.mkdir()
            marked.mkdir()
            (stock/'index.js').write_text('v1')
            (marked/'index.js').write_text('v2')
            with self.assertRaisesRegex(ValueError, 'index.js'):
                sdk.check_modules(stock, marked)

    def test_host_intervals(self):
        detailed = json.loads(Path(__file__).with_name('host.json').read_text())
        sdk.validate(detailed)
        detailed['trials'][1]['parts'].pop('adjacent')
        with self.assertRaisesRegex(ValueError, 'stage'):
            sdk.validate(detailed)

    def test_compare_inputs(self):
        detailed, coarse = [json.loads(Path(__file__).with_name(f'{name}.json').read_text())
                            for name in ['host', 'sdk']]
        self.assertEqual(detailed['bundle'], coarse['bundle'])
        self.assertEqual(detailed['entrySha256']['stock'], coarse['entrySha256']['stock'])
        detailed['hostBundle']['flags'] = []
        with self.assertRaisesRegex(ValueError, 'settings'):
            sdk.validate(detailed)


class LabControls(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name('lab.json').read_text())
        lab.validate(self.data)

    def test_broken_blocks(self):
        self.data['trials'].pop()
        with self.assertRaisesRegex(ValueError, 'blocks'):
            lab.validate(self.data)

    def test_missing_404(self):
        self.data['trials'][2]['requests'].pop('miss')
        with self.assertRaisesRegex(ValueError, 'measurements'):
            lab.validate(self.data)

    def test_managed_miss_requires_disposal(self):
        headers = {'X-Probe-Scope': '1', 'X-Probe-Disposals': '1'}
        response = SimpleNamespace(status=404, getheader=headers.get)
        assembly = self.data['assemblyId']
        self.assertEqual(lab.check('miss', True, response, b'', assembly), assembly)
        headers.pop('X-Probe-Disposals')
        with self.assertRaisesRegex(ValueError, 'disposal'):
            lab.check('miss', True, response, b'', assembly)

    def test_incomplete_measurement(self):
        self.data['trials'][0]['requests']['first'][1] = 0
        with self.assertRaisesRegex(ValueError, 'measurements'):
            lab.validate(self.data)


if __name__ == '__main__':
    unittest.main()
