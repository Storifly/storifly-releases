import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validateManifest, versionFromTag } from '../lib/manifest.mjs';

const exec = promisify(execFile);
const [tag, platform, arch, installerFile, smokeRoot] = process.argv.slice(2);
if (platform !== process.platform || arch !== process.arch) throw new Error('The runner architecture does not match the installer.');
const packageDir = path.join(smokeRoot, 'node_modules', '@storifly', 'desktop');
const version = versionFromTag(tag);
const manifest = validateManifest(JSON.parse(await fs.readFile(path.join(packageDir, 'release-manifest.json'))), version);
const installer = manifest.installers.find(item => item.platform === platform && item.arch === arch);
if (!installer || path.basename(installerFile) !== installer.name) throw new Error('Unexpected native installer.');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'storifly-consumer-'));
const powershell = path.join(process.env.SystemRoot || '', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const run = (file, args, extra = {}) => exec(file, args, { timeout: 180_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, ...extra });
let mounted = false;
const mount = path.join(temp, 'mount');
try {
  let executable;
  if (platform === 'darwin') {
    await fs.mkdir(mount);
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, installerFile]);
    mounted = true;
    const app = path.join(temp, 'Storifly Desktop.app');
    await run('/usr/bin/ditto', [path.join(mount, 'Storifly Desktop.app'), app]);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    await run('/usr/bin/codesign', ['--verify', '-R=anchor apple generic and certificate leaf[subject.OU] = "' + installer.signer + '"', app]);
    await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
    executable = path.join(app, 'Contents/MacOS/Storifly Desktop');
  } else {
    const installation = path.join(temp, 'installed');
    await run(installerFile, ['/S', '/D=' + installation]);
    const candidates = [installation, path.join(process.env.LOCALAPPDATA, 'Programs', 'storifly-desktop'),
      path.join(process.env.LOCALAPPDATA, 'Programs', 'Storifly Desktop')];
    for (const directory of candidates) {
      const candidate = path.join(directory, 'Storifly Desktop.exe');
      if ((await fs.stat(candidate).catch(() => null))?.isFile()) { executable = candidate; break; }
    }
    if (!executable) throw new Error('NSIS did not produce the installed executable.');
    await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "$s=Get-AuthenticodeSignature -LiteralPath $env:STORIFLY_APP; if ($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate -or $s.SignerCertificate.Subject -cne $env:STORIFLY_SIGNER) { exit 1 }"],
      { env: { ...process.env, STORIFLY_APP: executable, STORIFLY_SIGNER: installer.signer } });
  }
  const { stdout, stderr } = await run(executable, ['--user-data-dir=' + path.join(temp, 'profile')], {
    env: { ...process.env, STORIFLY_VERIFY_RENDERER_LOAD: '1' }
  });
  if (!(stdout + stderr).includes('"event":"renderer-loaded"')) throw new Error('The installed Desktop renderer did not start.');
  console.log(platform + '/' + arch + ' verified and started Desktop ' + version);
} finally {
  if (mounted) await run('/usr/bin/hdiutil', ['detach', mount]);
  await fs.rm(temp, { recursive: true, force: true });
}
