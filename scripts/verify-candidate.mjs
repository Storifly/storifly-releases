import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { packageName, repository, validateManifest, versionFromTag } from '../lib/manifest.mjs';

const [tag, source, archive] = process.argv.slice(2);
const version = versionFromTag(tag);
if (!/^[a-f0-9]{40}$/.test(source)) throw new Error('Expected a release commit.');
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const release = JSON.parse(gh('release', 'view', tag, '--repo', repository, '--json', 'isImmutable,isDraft,tagName'));
if (!release.isImmutable || release.isDraft || release.tagName !== tag ||
    gh('api', 'repos/' + repository + '/commits/' + tag, '--jq', '.sha').trim() !== source) {
  throw new Error('Expected an immutable public release at the checked-out commit.');
}
gh('release', 'verify', tag, '--repo', repository);
gh('attestation', 'verify', archive, '--repo', repository, '--signer-workflow', repository + '/.github/workflows/npm-release.yml',
  '--source-digest', source, '--source-ref', 'refs/tags/' + tag, '--deny-self-hosted-runners');
const extract = file => execFileSync('tar', ['-xzOf', archive, 'package/' + file]);
const pkg = JSON.parse(extract('package.json'));
if (pkg.name !== packageName || pkg.version !== version || pkg.scripts || pkg.private) throw new Error('Unexpected tested npm identity.');
const raw = extract('release-manifest.json');
validateManifest(JSON.parse(raw), version);
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'storifly-attestation-'));
try {
  const manifest = path.join(tmp, 'release-manifest.json');
  await fs.writeFile(manifest, raw);
  gh('release', 'verify-asset', tag, manifest, '--repo', repository);
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
console.log('sha512-' + createHash('sha512').update(await fs.readFile(archive)).digest('base64'));
