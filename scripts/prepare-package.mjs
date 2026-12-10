import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageName, validateManifest, versionFromTag } from '../lib/manifest.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [tag, manifestFile, stage] = process.argv.slice(2);
if (!stage) throw new Error('Usage: prepare-package.mjs TAG MANIFEST NEW_DIRECTORY');
const version = versionFromTag(tag);
const raw = await fs.readFile(manifestFile);
const manifest = validateManifest(JSON.parse(raw), version);
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
if (pkg.name !== packageName || !pkg.private || pkg.dependencies || pkg.optionalDependencies) throw new Error('Unexpected package template.');
delete pkg.private;
delete pkg.scripts;
pkg.version = version;
await fs.mkdir(stage);
for (const file of ['bin', 'lib', 'README.md']) await fs.cp(path.join(root, file), path.join(stage, file), { recursive: true });
await fs.chmod(path.join(stage, 'bin/storifly.mjs'), 0o755);
await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
await fs.writeFile(path.join(stage, 'release-manifest.json'), raw);
const runners = { darwin: { arm64: 'macos-15', x64: 'macos-15-intel' }, win32: { arm64: 'windows-11-arm', x64: 'windows-2025' } };
console.log(JSON.stringify({ include: manifest.installers.map(({ platform, arch, name }) => ({
  runner: runners[platform][arch], platform, arch, name
})) }));
