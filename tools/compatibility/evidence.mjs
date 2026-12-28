import { assess, parseProfile } from '../../src/EdgeBridge.Sdk/capabilities.mjs';

// Keep the report independent of diagnostic prose. Paths, command lines and
// user values can all occur in a build log, including a linker warning.
const actions = {
  EB001: 'Select .NET SDK 10.0.405.',
  EB002: 'Check the WebAssembly SDK, net10.0, browser-wasm and runtime 10.0.16.',
  EB003: 'Install the matching ASP.NET Core shared framework or check AspNetShared.',
  EB004: 'Check the Cloudflare publish profile and EdgeBridgePublish.',
  EB005: 'Check native dependencies, threads and AOT requirements.',
  EB006: 'Check Publish on the private EdgeBridge.Sdk reference.',
  EB007: 'Validate the capability profile and its opt-in setting.',
  EB008: 'Review the optional capability before relying on it.',
  EB009: 'Satisfy the required capability before packaging.',
  EB010: 'Set EdgeBridgeCompatibilityReport to true or false.',
  EB011: 'Check the SDK inspector, final Worker bundle and private intermediate output.',
  IL2026: 'Review the RequiresUnreferencedCode call and test a trimmed publish.',
  IL2104: 'Publish with TrimmerSingleWarn=false to inspect individual trim warnings.'
};

function action(code) {
  if (Object.hasOwn(actions, code)) return actions[code];
  if (code.startsWith('SYSLIB')) return 'Inspect the JSON source generator diagnostics and generated contracts.';
  if (code.startsWith('IL')) return 'Inspect the affected member in the linker or AOT output before publishing.';
  if (code.startsWith('WASM')) return 'Check the WebAssembly workload and runtime pack against the pinned SDK.';
  return 'Inspect the .NET SDK diagnostic and check the target framework and runtime.';
}

// Recognize English MSBuild console records, including the trimmer's
// subcategory and Windows drive letters. Bare code mentions are not findings.
const file = /(?:[a-z]:)?[^:]*\.(?:(?:[cf]s|vb)(?:proj)?|proj|props|targets|dll|exe)(?:\(\d+(?:,\d+){0,3}\))?/;
const origin = new RegExp(String.raw`^(?:EdgeBridge|ILLink|MSBuild|CSC|WASM|${file.source})\s*:\s*`, 'i');
const record = /^(?:(?:Trim|AOT) analysis\s+)?(warning|error)\s+(EB0(?:0[1-9]|1[01])|IL\d{4}|NETSDK\d{4}|WASM\d{4}|SYSLIB103\d)\s*:/i;

function checkText(value, max) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > max ||
      !value.isWellFormed() || value.includes('\0')) throw Error('Invalid diagnostic input.');
}

function diagnostics(log) {
  const result = {supplied:log != null, codes:[], warnings:0, errors:0, trimWarnings:0, trimErrors:0};
  if (log == null) return result;
  checkText(log, 8 * 1024 * 1024);
  const lines = new Set(), groups = new Map();
  for (const [raw] of log.matchAll(/[^\r\n]+/g)) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim().replace(/^\d+>\s*/, '');
    const match = record.exec(line.replace(origin, ''));
    // MSBuild often prints the same diagnostic again in its final summary.
    if (!match || lines.has(line)) continue;
    lines.add(line);
    const level = match[1].toLowerCase(), code = match[2].toUpperCase();
    const key = code + ' ' + level;
    if (!groups.has(key)) groups.set(key, {code, level, count:0, action:action(code)});
    if (groups.size > 512 || lines.size > 32768) throw Error('Too many build diagnostics.');
    groups.get(key).count++;
    const warning = level === 'warning';
    result[warning ? 'warnings' : 'errors']++;
    if (/^IL[12]/.test(code)) result[warning ? 'trimWarnings' : 'trimErrors']++;
  }
  result.codes = [...groups.keys()].sort().map(key => groups.get(key));
  return result;
}

// The SDK retains the authority over capability policy and evidence matching.
// No log line or static call site can attest a deployment.
export function evidence({profile, log, httpClient = false} = {}) {
  if (typeof httpClient !== 'boolean') throw Error('Invalid HTTP client setting.');
  const build = diagnostics(log);
  if (profile == null) return {diagnostics:build, capabilities:{supplied:false, results:[], blocked:false}};
  checkText(profile, 256 * 1024);
  try {
    const input = parseProfile(profile.replace(/^\uFEFF/, ''));
    return {diagnostics:build, capabilities:{supplied:true, ...assess(input, {httpClient})}};
  } catch {
    // SyntaxError messages can quote the submitted text.
    throw Error('Invalid EdgeBridge capability profile.');
  }
}
