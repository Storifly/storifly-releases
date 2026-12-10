import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { versionFromTag } from '../lib/manifest.mjs';

// npm retains immutable published tarballs beyond GitHub Actions artifact retention.
const [tag, file, mode] = process.argv.slice(2);
const version = versionFromTag(tag);
const url = 'https://registry.npmjs.org/@storifly/desktop/-/desktop-' + version + '.tgz';
const download = () => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
let response = await download();
if (mode === '--wait-for-registry') {
  for (let retry = 0; response.status === 404 && retry < 60; retry++) {
    await response.body?.cancel();
    await delay(10000);
    response = await download();
  }
}
if (!response.ok || !response.body) throw new Error('Published npm tarball is unavailable (HTTP ' + response.status + ').');
const chunks = [];
let length = 0;
for await (const chunk of response.body) {
  length += chunk.length;
  if (length > 5 * 1024 * 1024) throw new Error('Unexpected npm tarball size.');
  chunks.push(chunk);
}
await fs.writeFile(file, Buffer.concat(chunks), { flag: 'wx' });
