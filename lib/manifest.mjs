export const repository = 'Storifly/storifly-releases';
export const packageName = '@storifly/desktop';
const numeric = '(0|[1-9][0-9]*)';
const versionPattern = new RegExp('^' + numeric + '\\.' + numeric + '\\.' + numeric + '(?:-([a-zA-Z0-9-]+(?:\\.[a-zA-Z0-9-]+)*))?$');

export function versionFromTag(tag) {
  if (typeof tag !== 'string' || tag.length > 128 || !tag.startsWith('v')) throw new Error('Invalid release tag.');
  const version = tag.slice(1);
  const match = version.match(versionPattern);
  if (!match || match[4]?.split('.').some(part => /^0[0-9]+$/.test(part))) throw new Error('Invalid release version.');
  return version;
}

export function validateManifest(manifest, expectedVersion) {
  versionFromTag('v' + expectedVersion);
  if (manifest?.schemaVersion !== 1 || manifest.version !== expectedVersion ||
      typeof manifest.sourceSha !== 'string' || !/^[a-f0-9]{40}$/.test(manifest.sourceSha) ||
      !['macos', 'macos-windows'].includes(manifest.profile) || !Array.isArray(manifest.installers)) {
    throw new Error('Release manifest does not match this CLI version.');
  }
  const platforms = manifest.profile === 'macos' ? ['darwin'] : ['darwin', 'win32'];
  const missing = new Set(platforms.flatMap(platform => ['arm64', 'x64'].map(arch => platform + '/' + arch)));
  const signers = new Map();
  for (const entry of manifest.installers) {
    if (!entry || !missing.delete(entry.platform + '/' + entry.arch)) throw new Error('Unexpected or duplicate installer.');
    const mac = entry.platform === 'darwin';
    const expectedName = mac ? 'Storifly.Desktop-' + expectedVersion + '-mac-' + entry.arch + '.dmg'
      : 'Storifly.Desktop-Setup-' + expectedVersion + '-' + entry.arch + '.exe';
    if (entry.name !== expectedName || !Number.isSafeInteger(entry.size) || entry.size < 1 ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error('Invalid release asset.');
    const signer = entry.signer;
    if (typeof signer !== 'string' || !signer || signer.length > 1024 || signer !== signer.trim() || /[\x00-\x1f\x7f]/.test(signer) ||
        (mac ? !/^[A-Z0-9]{10}$/.test(signer) : !/(?:^|,\s*)CN=.+/i.test(signer)) ||
        (signers.has(entry.platform) && signers.get(entry.platform) !== signer)) throw new Error('Invalid installer publisher.');
    signers.set(entry.platform, signer);
  }
  if (missing.size) throw new Error('Release manifest is missing an installer.');
  return manifest;
}

export function selectInstaller(manifest, platform, arch) {
  const installer = manifest.installers.find(item => item.platform === platform && item.arch === arch);
  if (installer) return installer;
  const supported = manifest.installers.map(item => item.platform + '/' + item.arch).join(', ');
  throw new Error('Storifly Desktop ' + manifest.version + ' is unavailable for ' + platform + '/' + arch + '. Available: ' + supported + '.');
}
