import {lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';

function outside(directory, path) {
  const suffix = relative(realpathSync(directory), path);
  return isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep);
}

// Remove only a previous SDK report, including when a later publish disables
// analysis. A failed scan must not leave the old verdict on a new bundle.
function clearPrevious(file) {
  const stat = lstatSync(file, {throwIfNoEntry:false});
  if (!stat) return;
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error();
  const prior = JSON.parse(readFileSync(file, 'utf8'));
  if (prior.schema !== 1 || prior.symbols !== false || prior.artifact?.kind !== 'worker' ||
      !/^[0-9a-f]{64}$/.test(prior.artifact.sha256) || !Array.isArray(prior.analysis?.findings)) throw Error();
  unlinkSync(file);
}

try {
  const [intermediate, publish, bundle, enabled] = process.argv.slice(2);
  if (!/^(?:true|false)?$/i.test(enabled)) throw Error();
  const dir = realpathSync(intermediate);
  if (!outside(publish, dir) || !outside(bundle, dir)) throw Error();
  const output = join(dir, 'edgebridge-compatibility.json');
  clearPrevious(output);
  if (enabled.toLowerCase() === 'true') {
    const {report} = await import('./report.mjs');
    const result = report(['--bundle', bundle]);
    const stage = mkdtempSync(join(dir, '.edgebridge-report-'));
    try {
      const file = join(stage, 'report.json');
      writeFileSync(file, JSON.stringify(result, null, 2) + '\n', {mode:0o600, flag:'wx'});
      renameSync(file, output);
    } finally {
      rmSync(stage, {recursive:true, force:true});
    }
    const json = result.analysis.json;
    console.log(`EdgeBridge found ${json.possibleCalls} JSON calls on possible paths. ` +
      `Explicit metadata ${json.explicitMetadata}, anonymous defaults ${json.anonymousDefaults}, ` +
      `defaults with reflection disabled ${json.disabledDefaults}, resolver review ${json.resolverReview}.`);
    if (json.readerRisks.findings.length)
      console.log(`Review ${json.readerRisks.findings.length} generated JSON member(s) with a writer-only dependency. Test populated inputs.`);
    if (json.setup.options || json.setup.contexts)
      console.log(`Review JSON construction sites on possible paths. Options ${json.setup.options}, contexts ${json.setup.contexts}.`);
  }
} catch {
  // Neither tool output nor parser errors are safe to echo into build logs.
  console.error('EdgeBridge : error EB011: Check the SDK inspector, final Worker bundle and private intermediate output.');
  process.exitCode = 1;
}
