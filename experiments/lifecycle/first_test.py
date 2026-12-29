"""Offline replay and negative controls for the first-dispatch experiment."""
import json
import tempfile
import unittest
from pathlib import Path

import first


class Controls(unittest.TestCase):
    def setUp(self):
        self.report = json.loads(Path(__file__).with_name('first.json').read_text())
        first.validate(self.report)

    def test_incomplete_pairs(self):
        self.report['blocks'] = 1
        self.report['trials'] = self.report['trials'][:2 * len(first.STAGES)]
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            first.validate(self.report)

    def test_swapped_modes(self):
        rows = self.report['trials']
        rows[0], rows[1] = rows[1], rows[0]
        with self.assertRaisesRegex(ValueError, 'unordered'):
            first.validate(self.report)

    def test_unreconciled_interval(self):
        row = next(r for r in self.report['trials'] if 'first' in r)
        row['first'][5] += 1
        with self.assertRaisesRegex(ValueError, 'Intervals'):
            first.validate(self.report)

    def test_unexpected_markers(self):
        row = next(r for r in self.report['trials'] if 'first' not in r)
        row['repeat'] = []
        with self.assertRaisesRegex(ValueError, 'control interval'):
            first.validate(self.report)

    def test_missing_cpu(self):
        self.report['trials'][0]['reuse'][1] = 0
        with self.assertRaisesRegex(ValueError, 'sample'):
            first.validate(self.report)

    def test_missing_regex_nonmatch(self):
        self.report['regex'][0][0][1] = 200
        with self.assertRaisesRegex(ValueError, 'routing constraint'):
            first.validate(self.report)

    def test_leaked_owner(self):
        def stats(active=0, live=0):
            return dict(active=active, live=live, collections=2, disposed=2, outgoing=2)
        first.verify_stats('minimal', stats(), 2)
        for bad in (stats(1), stats(live=1), {**stats(), 'disposed': 1}):
            with self.assertRaises(ValueError):
                first.verify_stats('minimal', bad, 2)

    def test_mismatched_asset(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path/'server').mkdir()
            (path/'server/index.js').write_bytes(b'x')
            (path/'manifest.json').write_text(json.dumps(dict(
                main='Lifecycle.Worker', mode='consumer', compatibilityDate='2026-01-01',
                compatibilityFlags=first.FLAGS, files=[dict(name='index.js', bytes=1, sha256='0'*64)] * 13)))
            with self.assertRaisesRegex(ValueError, 'module identity'):
                first.prepare(path, path)


if __name__ == '__main__':
    unittest.main()
