import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {parseProfile} from '../../src/EdgeBridge.Sdk/capabilities.mjs';
import {assemblies, bundle, check, MiB, readText} from './artifact.mjs';
import {evidence} from './evidence.mjs';

const actions = {
  json:'Inspect each overload. Exercise the trimmed artifact with representative inputs.',
  http:'Check the named client, bound origin, cancellation and credential isolation.',
  state:'Test sharing, expiry, concurrent writes and restart across separate instances.',
  authentication:'Check scheme, key custody, isolation, revocation and rejection on each ingress.',
  hostedServices:'Verify initialization and shutdown. Move work that must outlive a request to a durable service.',
  configuration:'Check the configuration providers and generated bindings. Keep runtime secrets out of the bundle.',
  uploads:'Test complete multipart size, parser limits, buffering, cancellation and temporary file cleanup.'
};

function classify(f, reflection) {
  if (f.contract === 'context' || f.contract === 'type-info') return 'explicit-metadata';
  if (f.contract === 'default-options' && reflection === false) return 'default-disabled';
  if (f.anonymous && f.contract === 'default-options') return 'anonymous-default';
  return 'review-resolver';
}

function analyze(input, symbols, root) {
  const {images, artifact} = input;
  const tool = join(import.meta.dirname, 'bin/Release/net10.0/Inspector.dll');
  const result = spawnSync('dotnet', [tool], {
    cwd:import.meta.dirname, encoding:'utf8', maxBuffer:16 * MiB, timeout:60000,
    input:JSON.stringify({images:images.map(b=>b.toString('base64')), symbols, root:root ?? null})
  });
  check(result.status === 0);
  const {findings:sites, contextInventory, readerRisks, ...summary} = JSON.parse(result.stdout);
  // Keep construction evidence separate. A site may run once, and its
  // presence says nothing about the contract of a particular JSON call.
  const findings = sites.filter(f=>f.feature !== 'jsonSetup');
  const setup = sites.filter(f=>f.feature === 'jsonSetup');
  const allocations = setup.filter(f=>f.reachability === 'possible');
  const possible = findings.filter(f=>f.reachability === 'possible');
  const features = Object.entries(actions).map(([feature,action]) => {
    const matches = f => f.feature === feature || (feature === 'http' &&
      f.api.startsWith('System.Net.Http.Json.HttpClientJsonExtensions.'));
    const linked = possible.filter(matches);
    const missingClient = feature === 'http' && artifact.httpTransport === false;
    const missingMetadata = feature === 'json' && linked.some(f=>f.contract === 'default-options') &&
      artifact.reflectionDefault === false;
    return {feature, possible:linked.length,
      unlinked:findings.filter(f => f.reachability === 'unlinked' && matches(f)).length,
      status:linked.length && (missingClient || missingMetadata) ? 'needs-configuration' : 'unknown',
      action};
  });
  const calls = findings.filter(f=>f.feature === 'json');
  for (const call of calls) call.rule = classify(call, artifact.reflectionDefault);
  const active = calls.filter(c=>c.reachability === 'possible');
  const json = {
    contexts:contextInventory,
    readerRisks:{
      findings:readerRisks,
      action:'Check shared objects with a writer and an explicit null property initializer. Read populated members on the trimmed artifact.'
    },
    possibleCalls:active.length, explicitMetadata:active.filter(c=>c.rule === 'explicit-metadata').length,
    directContextAccessors:active.filter(c=>c.directContextAccessor).length,
    review:active.filter(c=>c.rule !== 'explicit-metadata').length,
    anonymousDefaults:active.filter(c=>c.rule === 'anonymous-default').length,
    disabledDefaults:active.filter(c=>c.rule === 'default-disabled').length,
    resolverReview:active.filter(c=>c.rule === 'review-resolver').length,
    setup:{
      options:allocations.filter(f=>f.api === 'JsonSerializerOptions').length,
      contexts:allocations.filter(f=>f.api === 'JsonSerializerContext subclass').length,
      unlinked:setup.length - allocations.length, findings:setup,
      action:'Check construction frequency. Reuse compatible settings only when converters and resolvers can safely be shared.'
    },
    rules:{
      'anonymous-default':'First-use candidate. Measure cold and repeat calls. Compare a named source-generated contract with byte-for-byte regression checks.',
      'default-disabled':'Default JSON reflection is off. Supply explicit metadata and exercise the published call.',
      'review-resolver':'Inspect options, registered resolvers and trimming. This overload alone cannot prove reflection.',
      'explicit-metadata':'A context or type-info parameter is present. Verify its origin and complete type coverage.'
    }
  };
  return {...summary, features, json, findings};
}

export function report(args) {
  const single = {type:'string'}, repeated = {type:'string', multiple:true, default:[]};
  const {values:v, tokens} = parseArgs({args, tokens:true, options:{
    dll:repeated, bundle:single, include:repeated, root:single, 'build-log':single,
    profile:single, deployment:single, symbols:{type:'boolean', default:false}
  }});
  const once = tokens.filter(t=>t.kind === 'option' && !['dll','include'].includes(t.name)).map(t=>t.name);
  check(new Set(once).size === once.length && !!v.profile === !!v.deployment);
  check(!Object.values(v).some(value => value === '') && !v.dll.includes('') && !v.include.includes(''));
  check(!(v.bundle && v.dll.length) && (v.bundle || v.dll.length || v['build-log']));
  check(v.bundle || (!v.profile && !v.include.length));
  const input = v.bundle ? bundle(v.bundle, v.include) : v.dll.length ? assemblies(v.dll) : null;
  check(input || (!v.root && !v.symbols));
  const artifact = input?.artifact ?? null;
  const log = v['build-log'] ? readText(v['build-log'], 8 * MiB) : null;
  const profile = v.profile ? readText(v.profile, 256 * 1024) : null;
  const {diagnostics, capabilities} = evidence({log, profile, httpClient:artifact?.httpTransport === true});
  if (profile !== null) {
    // Match the exact supplied Worker manifest as well as the SDK's deployment,
    // revision, runtime, route, policy and control checks. Reject stale annotations.
    const declared = parseProfile(profile);
    check(declared.revision === artifact.sha256 && declared.deployment === v.deployment);
  }
  return {schema:1, symbols:v.symbols, artifact, diagnostics, capabilities,
    analysis:input ? analyze(input, v.symbols, v.root) : null,
    limitations:[
      'Static call paths are possible, not measured. An unlinked method can still run through runtime dispatch.',
      'If roots is zero, add an entry assembly or select a unique --root Type::Method.',
      'Context and accessor counts do not guarantee that a given call uses generated metadata.',
      'Route controls are operator assertions. Use a distinct deployment ID for each host configuration.',
      'Build logs are supplied independently. No automatic deployment or performance approval.'
    ]};
}

if (import.meta.main) {
  if (process.argv.length === 3 && process.argv[2] === '--help') {
    console.log('Build once with dotnet build tools/compatibility -c Release\n' +
      'node tools/compatibility/report.mjs (--dll FILE ... | --bundle DIR [--include NAME ...])\n' +
      '    [--root Type::Method] [--symbols] [--build-log FILE] [--profile FILE --deployment ID]\n' +
      'A build log alone is also accepted. Use only trusted artifacts. Keep --symbols output private.');
    process.exit(0);
  }
  try {
    console.log(JSON.stringify(report(process.argv.slice(2)), null, 2));
  } catch {
    // Never echo parser messages, the input, child process output or local paths.
    console.error('Cannot generate compatibility report. Build the Release inspector, check inputs, root and profile revision. See tools/compatibility/README.md.');
    process.exitCode = 1;
  }
}
