import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, test } from 'node:test';
import { deliver } from '../lib/download.mjs';
import { selectInstaller, validateManifest, versionFromTag } from '../lib/manifest.mjs';
import { nativeArchitecture, openInstaller, verifyNative } from '../lib/native.mjs';
import { publishChannel } from '../scripts/npm-channel.mjs';
import { matchQualification } from '../scripts/record-performance.mjs';

const bytes = Buffer.from('installer fixture');
const hash = createHash('sha256').update(bytes).digest('hex');
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const version = '1.2.3';
const tag = 'v' + version;
const record = { name: '@storifly/desktop', version, dist: { integrity, attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } } };
const makeManifest = (profile = 'macos') => ({
  schemaVersion: 1, version, sourceSha: 'a'.repeat(40), profile,
  installers: (profile === 'macos' ? ['darwin'] : ['darwin', 'win32']).flatMap(platform => ['arm64', 'x64'].map(arch => ({
    platform, arch, size: bytes.length, sha256: hash,
    signer: platform === 'darwin' ? '12345ABCDE' : 'CN=Storifly, O=Company, C=BR',
    name: platform === 'darwin' ? 'Storifly.Desktop-1.2.3-mac-' + arch + '.dmg' : 'Storifly.Desktop-Setup-1.2.3-' + arch + '.exe'
  })))
});
let output, manifest, installer;
beforeEach(async () => {
  output = await fs.mkdtemp(path.join(os.tmpdir(), 'storifly-test-'));
  manifest = makeManifest();
  installer = manifest.installers[0];
});
afterEach(async () => fs.rm(output, { recursive: true, force: true }));
const deliverFile = (mode, options = {}) => deliver({ mode, output, manifest, version }, {
  platform: 'darwin', arch: 'arm64', fetchAsset: async () => new Response(bytes), verify: async () => {}, ...options
});

test('public qualification binds the measured installers and rejects a Studio regression', () => {
  const raw = Buffer.from(JSON.stringify(manifest));
  const report = {
    schemaVersion: 1, tag, sourceSha: manifest.sourceSha, manifestSha256: createHash('sha256').update(raw).digest('hex'),
    targets: manifest.installers.map(({ platform, arch, size, sha256 }) => ({
      platform, arch, size, sha256, sourceAsarSha256: hash, previousAsarSha256: hash,
      evidence: { baseline: hash, candidate: hash, compression: hash },
      hardware: { coldStartupP95Ms: [100, 103], studioOpenP95Ms: [50, 55], frameP95Ms: [17, 17] },
      compression: { selected: 'normal', normalBytes: size, maximumBytes: size - 1, normalInstallP50Ms: 100, maximumInstallP50Ms: 120 }
    }))
  };
  assert.deepEqual(matchQualification(report, raw), report);
  assert.throws(() => matchQualification({ ...report, targets: report.targets.slice(1) }, raw));
  assert.throws(() => matchQualification({ ...report, manifestSha256: '0'.repeat(64) }, raw));
  report.targets[1].hardware.studioOpenP95Ms = [51.9, 60.2];
  assert.throws(() => matchQualification(report, raw), /studioOpenP95Ms/);
});

test('manifest binds exactly one installer for every platform and architecture in its profile', () => {
  for (const profile of ['macos', 'macos-windows']) {
    const full = makeManifest(profile);
    assert.equal(validateManifest(full, version), full);
    for (const expected of full.installers) assert.equal(selectInstaller(full, expected.platform, expected.arch), expected);
  }
  for (const value of ['v01.0.0', 'v0.1', '1.2.3', 'v0.1.0-beta.01', 'v1.0.0;env', 'v1.2.3/foo', null]) assert.throws(() => versionFromTag(value));
  assert.equal(versionFromTag('v10.21.0-rc.9'), '10.21.0-rc.9');
  assert.throws(() => validateManifest(manifest, '2.0.0'));
  for (const change of [
    m => { m.schemaVersion++; }, m => { m.profile = 'linux'; }, m => { m.sourceSha = 'aa'; },
    m => { m.installers.pop(); }, m => { m.installers[1] = m.installers[0]; }, m => { m.installers[0].size = Infinity; },
    m => { m.installers[0].size = -1; }, m => { m.installers[0].sha256 = 'x'.repeat(64); },
    m => { m.installers[0].name = '../installer.exe'; }, m => { m.installers[0].signer = '" or true'; },
    m => { m.installers[1].signer = '98765ABCDE'; }, m => { m.installers[0].arch = 'ia32'; },
    m => { m.installers[2].signer = 'invalid'; }, m => { m.installers[2].signer = 'CN=foo\n42'; }
  ]) {
    const invalid = makeManifest('macos-windows'); change(invalid); assert.throws(() => validateManifest(invalid, version));
  }
});

test('unsupported targets stop before a download', async () => {
  await assert.rejects(deliverFile('download', { platform: 'win32', fetchAsset: () => assert.fail('unexpected download') }), /unavailable for win32\/arm64/);
  await assert.rejects(deliverFile('unknown'), /Expected install or download/);
  await assert.rejects(deliverFile('install', { arch: undefined, platform: 'linux' }), /unavailable for linux/);
  assert.deepEqual(await fs.readdir(output), []);
});

test('download only exposes the signed, digest-checked bytes', async () => {
  const requests = [];
  const file = await deliverFile('download', {
    fetchAsset: async (url, { redirect }) => {
      assert.equal(redirect, 'manual'); requests.push(url.href);
      return requests.length === 1
        ? new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/download/a' } })
        : new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } });
    },
    verify: async (staged, entry) => { assert.equal(entry, installer); assert.deepEqual(await fs.readFile(staged), bytes); },
    launch: () => assert.fail('download must not open the installer')
  });
  assert.equal(requests[0], 'https://github.com/Storifly/storifly-releases/releases/download/v1.2.3/' + installer.name);
  assert.equal(file, path.join(output, installer.name));
  assert.deepEqual(await fs.readdir(output), [installer.name]);
  await assert.rejects(deliverFile('download'), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('concurrent downloads never leave a partial destination', async () => {
  const results = await Promise.allSettled([deliverFile('download'), deliverFile('download')]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.deepEqual(await fs.readdir(output), [installer.name]);
  assert.deepEqual(await fs.readFile(path.join(output, installer.name)), bytes);
});

test('a download preserves its destination link', { skip: process.platform === 'win32' }, async () => {
  const other = path.join(output, 'original');
  await fs.writeFile(other, 'keep');
  await fs.symlink(other, path.join(output, installer.name));
  await assert.rejects(deliverFile('download'), { code: 'EEXIST' });
  assert.equal(await fs.readFile(other, 'utf8'), 'keep');
});

test('install only launches after native verification and retains the file for the system installer', async () => {
  const calls = [];
  const file = await deliverFile('install', {
    verify: async file => { calls.push(['verify', file]); },
    launch: async file => { calls.push(['launch', file]); }
  });
  assert.deepEqual(calls, [['verify', file], ['launch', file]]);
  assert.deepEqual(await fs.readFile(file), bytes);
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
});

test('truncation, overflow, a hash mismatch, HTTP errors and untrusted redirects abort and clean up', async () => {
  const responses = [
    () => new Response(''),
    () => new Response(Buffer.alloc(bytes.length + 1)),
    () => new Response(Buffer.alloc(bytes.length)),
    () => new Response(bytes, { headers: { 'content-length': '1' } }),
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 200 }),
    () => new Response(null, { status: 301 }),
    ...['http://github.com/file', 'https://example.com/file', 'https://user@github.com/file', 'https://github.com:81/file', 'https://github.com/loop']
      .map(location => () => new Response(null, { status: 307, headers: { location } })),
    () => new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.error(new Error('disconnected')); } }))
  ];
  for (const respond of responses) {
    await assert.rejects(deliverFile('install', { fetchAsset: respond, verify: () => assert.fail('unexpected verification'), launch: () => assert.fail('unexpected launch') }));
    assert.deepEqual(await fs.readdir(output), []);
  }
});

test('a native trust rejection and a launch failure leave no staged file', async () => {
  await assert.rejects(deliverFile('install', { verify: () => { throw Error('publisher mismatch'); }, launch: () => assert.fail() }), /publisher mismatch/);
  await assert.rejects(deliverFile('install', { launch: () => { throw Error('cannot open'); } }), /cannot open/);
  assert.deepEqual(await fs.readdir(output), []);
});

test('native verification enforces platform identity and launch keeps the path out of command source', async () => {
  const calls = [];
  const execute = (...args) => calls.push(args);
  const file = "C:\\Folder with spaces\\dollar '$'.exe";
  await verifyNative(file, installer, execute);
  await openInstaller(file, 'darwin', execute);
  assert.deepEqual(calls.map(([cmd]) => cmd), ['/usr/bin/xattr', '/usr/bin/codesign', '/usr/sbin/spctl', '/usr/bin/open']);
  assert.ok(calls[0][1].includes('com.apple.quarantine'));
  assert.match(calls[1][1].join(' '), /12345ABCDE/);
  assert.match(calls[1][1].join(' '), /1\.2\.840\.113635\.100\.6\.1\.13/);
  calls.length = 0;
  await verifyNative(file, makeManifest('macos-windows').installers[2], execute);
  await openInstaller(file, 'win32', execute);
  for (const [, args, options] of calls) { assert.ok(!args.join(' ').includes(file)); assert.equal(options.env.STORIFLY_INSTALLER_FILE, file); }
  assert.match(calls[0][1].at(-1), /TimeStamperCertificate/);
  assert.match(calls[0][1].at(-1), /ZoneId=3/);
  assert.match(calls[0][1].at(-1), /SignerCertificate.Subject/);
  assert.match(calls[0][1].at(-1), /-LiteralPath/);
});

test('native CPU selection handles Rosetta and emulated Windows Node', async () => {
  assert.equal(await nativeArchitecture('darwin', 'x64', {}, () => ({ stdout: '1\n' })), 'arm64');
  assert.equal(await nativeArchitecture('darwin', 'x64', {}, () => { throw Error('absent'); }), 'x64');
  assert.equal(await nativeArchitecture('win32', 'x64', { PROCESSOR_ARCHITEW6432: 'ARM64' }), 'arm64');
  assert.equal(await nativeArchitecture('win32', 'ia32', { PROCESSOR_ARCHITECTURE: 'x86', PROCESSOR_ARCHITEW6432: 'AMD64' }), 'x64');
  assert.equal(await nativeArchitecture('win32', 'ia32', {}), 'ia32');
  assert.equal(await nativeArchitecture('darwin', 'x64', {}, () => ({ stdout: '0' })), 'x64');
  assert.equal(await nativeArchitecture('linux', 'arm64', {}), 'arm64');
});

test('Mac rejects an ordinary file with an expected team before opening', { skip: process.platform !== 'darwin' }, async () => {
  await assert.rejects(deliverFile('install', { verify: verifyNative, launch: () => assert.fail('unsigned file was opened') }));
  assert.deepEqual(await fs.readdir(output), []);
});

test('npm registry recovery requires the exact saved bytes and provenance', async () => {
  const archive = path.join(output, 'desktop.tgz'); await fs.writeFile(archive, bytes);
  const args = { operation: 'pilot', tag, archive: path.relative(process.cwd(), archive), integrity };
  let hasPackage = false;
  let published = 0;
  const deps = { read: async () => hasPackage ? record : null, run: async (cmd, args) => {
    assert.equal(cmd, 'npm'); assert.equal(args[1], archive); assert.ok(args.includes('--tag=next')); assert.ok(args.includes('--provenance'));
    hasPackage = true; published++;
  }, wait: async () => {} };
  await publishChannel(args, deps);
  await publishChannel(args, deps);
  assert.equal(published, 1);
  hasPackage = false;
  await publishChannel(args, { ...deps, run: async () => { hasPackage = true; throw Error('lost publish response'); } });
  for (const existing of [{ ...record, version: '1.2.4' }, { ...record, dist: { integrity: 'bad' } },
    { ...record, dist: { integrity, attestations: { provenance: { predicateType: 'unexpected' } } } }]) {
    await assert.rejects(publishChannel(args, { ...deps, read: async () => existing }), /identity or provenance/);
  }
  await assert.rejects(publishChannel(args, { ...deps, read: async () => ({ ...record, dist: { integrity } }) }), /provenance is still unavailable/);
  await fs.writeFile(archive, 'bad');
  await assert.rejects(publishChannel(args, deps), /saved tarball/);
});

test('waits for an accepted npm upload and its provenance through registry processing', async () => {
  const archive = path.join(output, 'desktop.tgz');
  await fs.writeFile(archive, bytes);
  let elapsed = 0;
  let uploads = 0;
  const processing = { ...record, dist: { integrity } };
  const read = async () => {
    if (elapsed < 90000) return null;
    if (elapsed < 120000) return processing;
    return record;
  };
  const deps = { read, wait: async ms => { elapsed += ms; }, run: async () => { uploads++; } };
  await publishChannel({ operation: 'pilot', tag, archive, integrity }, deps);
  assert.equal(uploads, 1);
  elapsed = 90000;
  await publishChannel({ operation: 'pilot', tag, archive, integrity }, deps);
  assert.equal(uploads, 1);
});

test('unavailable registries, missing attestations and unsupported stable requests fail closed', async t => {
  const archive = path.join(output, 'desktop.tgz'); await fs.writeFile(archive, bytes);
  const args = { operation: 'pilot', tag, archive, integrity };
  let status = 502;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.redirect, 'error');
    return new Response(status === 200 ? JSON.stringify(record) : null, { status });
  });
  await assert.rejects(publishChannel(args), /HTTP 502/);
  status = 200;
  await publishChannel(args);
  status = 404;
  const deps = { run: async () => { throw Error('publisher unavailable'); }, wait: async () => {} };
  await assert.rejects(publishChannel(args, deps), /publisher unavailable/);
  await assert.rejects(publishChannel(args, { ...deps, run: async () => {} }), /registry processing/);
  await assert.rejects(publishChannel({ ...args, operation: 'wipe' }), /Unknown publication/);
  await assert.rejects(publishChannel({ ...args, operation: 'promote', tag: tag + '-rc.1' }), /production version/);
  await assert.rejects(publishChannel({ ...args, operation: 'rollback', previous: 'invalid' }), /Invalid release tag/);
  const lagging = { read: async url => url.endsWith('/' + version) ? record : null, run: async () => {}, wait: async () => {} };
  await assert.rejects(publishChannel({ ...args, operation: 'rollback', previous: 'v2.0.0' }, lagging), /since approval/);
  await assert.rejects(publishChannel({ ...args, operation: 'promote', previous: 'none' }, lagging), /not converged/);
});

test('stable recovers after moving one channel and rejects concurrent promotion', async () => {
  const archive = path.join(output, 'desktop.tgz'); await fs.writeFile(archive, bytes);
  const args = { operation: 'promote', tag, previous: 'none', archive, integrity };
  let npmLatest, ghLatest, moves = [];
  const deps = {
    read: async url => url.includes('/releases/latest') ? (ghLatest && { tag_name: ghLatest }) :
      url.endsWith('/' + version) ? record : { 'dist-tags': { latest: npmLatest } },
    run: async (cmd, args) => {
      moves.push(cmd);
      if (cmd === 'npm') npmLatest = version;
      else if (moves.length === 2) throw Error('GitHub unavailable');
      else {
        assert.ok(args.includes('--prerelease=false'));
        assert.ok(args.includes('--latest'));
        ghLatest = args[2];
      }
    },
    wait: async () => {}
  };
  await assert.rejects(publishChannel(args, deps), /unavailable/);
  await publishChannel(args, deps);
  assert.deepEqual(moves, ['npm', 'gh', 'gh']); assert.equal(ghLatest, tag);
  await publishChannel(args, deps); assert.equal(moves.length, 3);
  ghLatest = 'v2.0.0';
  await assert.rejects(publishChannel(args, deps), /since approval/);
});

test('first promotion accepts only the published metadata reservation on npm', async () => {
  const archive = path.join(output, 'desktop.tgz');
  await fs.writeFile(archive, bytes);
  const args = { operation: 'promote', tag, previous: 'none', archive, integrity };
  const reservation = '0.0.0-bootstrap';
  const pinned = 'sha512-ykjkqDYzD3Vn1xeHusfPPEsP/uaPQ4nphBamTU4NhFhaprBTS2gh+tkDzoWp0gJGM4JK5bp2W+xdsgdLR6hl7A==';
  const tags = { latest: reservation, bootstrap: reservation };
  const dist = { integrity: 'sha512-unexpected' };
  const pkg = { name: record.name, 'dist-tags': tags, versions: { [reservation]: { dist } } };
  let githubLatest = null;
  const moves = [];
  const deps = {
    read: async url => {
      if (url.endsWith('/releases/latest')) return githubLatest;
      return url.endsWith('/' + version) ? record : pkg;
    },
    run: async cmd => {
      moves.push(cmd);
      if (cmd === 'npm') tags.latest = version;
      if (cmd === 'gh') githubLatest = { tag_name: tag };
    },
    wait: async () => {}
  };
  await assert.rejects(publishChannel(args, deps), /since approval/);
  dist.integrity = pinned;
  await assert.rejects(publishChannel({ ...args, operation: 'rollback' }, deps), /since approval/);
  tags.bootstrap = '0.0.0-other';
  await assert.rejects(publishChannel(args, deps), /since approval/);
  tags.bootstrap = reservation;
  assert.deepEqual(moves, []);
  await publishChannel(args, deps);
  assert.deepEqual(moves, ['npm', 'gh']);
});

test('the packed npm artifact installs offline in a clean consumer and reports its immutable version', async () => {
  const manifestFile = path.join(output, 'manifest.json'); const stage = path.join(output, 'stage');
  await fs.writeFile(manifestFile, JSON.stringify(makeManifest('macos-windows')));
  const matrix = JSON.parse(execFileSync(process.execPath, ['scripts/prepare-package.mjs', tag, manifestFile, stage], { encoding: 'utf8' }));
  assert.equal(matrix.include.length, 4);
  const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { encoding: 'utf8' });
  const [preview] = JSON.parse(npm('pack', stage, '--dry-run', '--json', '--ignore-scripts'));
  assert.deepEqual(preview.files.map(file => file.path).sort(), ['README.md', 'bin/storifly.mjs', 'lib/download.mjs', 'lib/manifest.mjs', 'lib/native.mjs', 'package.json', 'release-manifest.json'].sort());
  const [packed] = JSON.parse(npm('pack', stage, '--json', '--pack-destination=' + output, '--ignore-scripts'));
  const consumer = path.join(output, 'clean-consumer');
  npm('install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', '--prefix', consumer, path.join(output, packed.filename));
  const cli = path.join(consumer, 'node_modules/@storifly/desktop/bin/storifly.mjs');
  assert.equal(execFileSync(process.execPath, [cli, '--version'], { encoding: 'utf8' }).trim(), version);
  assert.match(execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }), /download/);
  assert.throws(() => execFileSync(process.execPath, [cli, 'foo'], { stdio: 'pipe' }));
  // Run the installed bin: only substitute the network response and its Downloads directory.
  const mockNetwork = path.join(output, 'partial-download.mjs');
  await fs.writeFile(mockNetwork, `import os from 'node:os';
    os.homedir = () => ${JSON.stringify(output)};
    globalThis.fetch = async () => new Response('truncated fixture');`);
  for (const args of [['download', '--output', path.join(output, 'target')], ['install']]) {
    assert.throws(() => execFileSync(process.execPath, ['--import', pathToFileURL(mockNetwork).href, cli, ...args], { stdio: 'pipe' }), error => {
      assert.equal(error.status, 1);
      assert.match(error.stderr.toString(), /verified release|declared size|unavailable for/);
      return true;
    });
  }
});
