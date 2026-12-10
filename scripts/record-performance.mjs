import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repository, validateManifest, versionFromTag } from '../lib/manifest.mjs';

function digest(value) {
  assert.equal(typeof value, 'string');
  assert.match(value, /^[a-f0-9]{64}$/);
  return value;
}

function positive(value) {
  assert.ok(Number.isFinite(value) && value > 0, 'expected a positive measurement');
  return value;
}

// Build the public predicate from the declared measurements only. Full hardware reports stay private.
export function matchQualification(report, manifestBytes) {
  assert.equal(report.schemaVersion, 1);
  const manifest = validateManifest(JSON.parse(manifestBytes), versionFromTag(report.tag));
  const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
  assert.equal(report.manifestSha256, manifestSha256, 'the measured and published manifests differ');
  assert.equal(report.sourceSha, manifest.sourceSha);
  assert.ok(Array.isArray(report.targets));
  assert.equal(report.targets.length, manifest.installers.length);
  const targets = manifest.installers.map(({ platform, arch, sha256, size }) => {
    const target = report.targets.find(row => row.platform === platform && row.arch === arch);
    assert.ok(target, 'missing measurements for ' + platform + '/' + arch);
    assert.equal(target.sha256, sha256);
    assert.equal(target.size, size);
    const evidence = {};
    for (const name of ['baseline', 'candidate', 'compression']) evidence[name] = digest(target.evidence[name]);
    const hardware = {};
    for (const name of ['coldStartupP95Ms', 'studioOpenP95Ms', 'frameP95Ms']) {
      const pair = target.hardware[name];
      assert.ok(Array.isArray(pair) && pair.length === 2);
      const baseline = positive(pair[0]);
      const candidate = positive(pair[1]);
      assert.ok(candidate <= baseline * 1.1, name + ' exceeds the hardware regression limit');
      hardware[name] = [baseline, candidate];
    }
    const { normalBytes, maximumBytes, normalInstallP50Ms, maximumInstallP50Ms } = target.compression;
    for (const bytes of [normalBytes, maximumBytes]) assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
    positive(normalInstallP50Ms);
    positive(maximumInstallP50Ms);
    const selected = maximumBytes <= normalBytes * 0.97 && maximumInstallP50Ms <= normalInstallP50Ms * 1.1
      ? 'maximum' : 'normal';
    assert.equal(target.compression.selected, selected);
    assert.equal(size, selected === 'maximum' ? maximumBytes : normalBytes);
    return { platform, arch, sha256, size, hardware, evidence,
      sourceAsarSha256: digest(target.sourceAsarSha256), previousAsarSha256: digest(target.previousAsarSha256),
      compression: { selected, normalBytes, maximumBytes, normalInstallP50Ms, maximumInstallP50Ms } };
  });
  return { schemaVersion: 1, tag: report.tag, sourceSha: manifest.sourceSha, manifestSha256, targets };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { client_payload: report } = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  versionFromTag(report.tag);
  const directory = path.join(process.env.RUNNER_TEMP, 'qualification');
  await mkdir(directory);
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  const release = JSON.parse(gh('release', 'view', report.tag, '--repo', repository, '--json', 'tagName,isDraft,isImmutable'));
  assert.deepEqual(release, { tagName: report.tag, isDraft: false, isImmutable: true });
  gh('release', 'verify', report.tag, '--repo', repository);
  gh('release', 'download', report.tag, '--repo', repository, '--pattern', 'release-manifest.json', '--dir', directory);
  const manifestFile = path.join(directory, 'release-manifest.json');
  gh('release', 'verify-asset', report.tag, manifestFile, '--repo', repository);
  const predicate = matchQualification(report, await readFile(manifestFile));
  await writeFile(path.join(directory, 'measurements.json'), JSON.stringify(predicate) + '\n');
}
