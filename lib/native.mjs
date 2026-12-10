import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const powershell = () => path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export async function nativeArchitecture(platform = process.platform, arch = process.arch, env = process.env, execute = exec) {
  if (platform === 'darwin' && arch === 'x64') {
    try {
      if ((await execute('/usr/sbin/sysctl', ['-in', 'sysctl.proc_translated'])).stdout.trim() === '1') return 'arm64';
    } catch { /* Intel tools and older macOS versions may lack this key. */ }
  }
  if (platform === 'win32') {
    const host = (env.PROCESSOR_ARCHITEW6432 || env.PROCESSOR_ARCHITECTURE || '').toUpperCase();
    if (host === 'ARM64') return 'arm64';
    if (host === 'AMD64') return 'x64';
  }
  return arch;
}

export async function verifyNative(file, installer, execute = exec) {
  if (installer.platform === 'darwin') {
    // Node downloads must carry the same quarantine metadata as browser downloads.
    const timestamp = Math.floor(Date.now() / 1000).toString(16);
    await execute('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;' + timestamp + ';Storifly Desktop;', file]);
    const requirement = 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' + installer.signer + '"';
    await execute('/usr/bin/codesign', ['--verify', '--strict', '-R=' + requirement, file]);
    await execute('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', file]);
    return;
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Set-Content -LiteralPath $env:STORIFLY_INSTALLER_FILE -Stream Zone.Identifier -Encoding Ascii -Value @("[ZoneTransfer]", "ZoneId=3")',
    '$signature = Get-AuthenticodeSignature -LiteralPath $env:STORIFLY_INSTALLER_FILE',
    "if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or !$signature.TimeStamperCertificate -or $signature.SignerCertificate.Subject -cne $env:STORIFLY_EXPECTED_PUBLISHER) { throw 'Invalid timestamped installer publisher.' }"
  ].join('; ');
  await execute(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, env: { ...process.env, STORIFLY_INSTALLER_FILE: file, STORIFLY_EXPECTED_PUBLISHER: installer.signer }
  });
}

export async function openInstaller(file, platform, execute = exec) {
  if (platform === 'darwin') {
    await execute('/usr/bin/open', [file]);
  } else {
    await execute(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; Start-Process -FilePath $env:STORIFLY_INSTALLER_FILE"], {
      windowsHide: true, env: { ...process.env, STORIFLY_INSTALLER_FILE: file }
    });
  }
}
