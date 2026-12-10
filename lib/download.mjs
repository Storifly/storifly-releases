import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { repository, selectInstaller, validateManifest } from './manifest.mjs';
import { nativeArchitecture, openInstaller, verifyNative } from './native.mjs';

const cdn = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

async function assetResponse(version, name, fetchAsset) {
  let url = new URL('https://github.com/' + repository + '/releases/download/v' + version + '/' + name);
  const signal = AbortSignal.timeout(15 * 60_000);
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetchAsset(url, { redirect: 'manual', signal, headers: { 'Accept-Encoding': 'identity' } });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error('Download failed (HTTP ' + response.status + ').');
    const location = response.headers.get('location');
    if (!location) throw new Error('Missing release download location.');
    url = new URL(location, url);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !cdn.has(url.hostname)) {
      throw new Error('Unexpected release download host.');
    }
  }
  throw new Error('Too many release download redirects.');
}

async function saveVerifiedBytes(file, installer, response) {
  const declared = response.headers.get('content-length');
  if (declared !== null && declared !== String(installer.size)) {
    await response.body.cancel();
    throw new Error('Installer size differs from the release manifest.');
  }
  const stream = await fs.open(file, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > installer.size) throw new Error('Installer exceeds its declared size.');
      hash.update(chunk);
      await stream.writeFile(chunk);
    }
  } finally {
    await stream.close();
  }
  if (size !== installer.size || hash.digest('hex') !== installer.sha256) {
    throw new Error('Installer does not match the verified release.');
  }
}

// For install, keep the verified file in a private Downloads subdirectory. The OS
// may reopen it after the launch request returns (notably DiskImageMounter).
export async function deliver({ mode, version, manifest, output }, {
  platform = process.platform, arch, fetchAsset = fetch, verify = verifyNative, launch = openInstaller
} = {}) {
  if (mode !== 'download' && mode !== 'install') throw new Error('Expected install or download.');
  validateManifest(manifest, version);
  const installer = selectInstaller(manifest, platform, arch ?? await nativeArchitecture(platform));
  const destination = path.resolve(output ?? (mode === 'install' ? path.join(os.homedir(), 'Downloads') : '.'));
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  const folder = await fs.mkdtemp(path.join(destination, mode === 'install' ? 'Storifly-' : '.storifly-'));
  let keep = false;
  try {
    const staged = path.join(folder, installer.name);
    await saveVerifiedBytes(staged, installer, await assetResponse(version, installer.name, fetchAsset));
    await verify(staged, installer);
    if (mode === 'install') {
      await launch(staged, platform);
      keep = true;
      return staged;
    }
    // Publish atomically on the same volume, preserving an existing file or symlink.
    const result = path.join(destination, installer.name);
    await fs.link(staged, result);
    return result;
  } finally {
    if (!keep) await fs.rm(folder, { recursive: true, force: true });
  }
}
