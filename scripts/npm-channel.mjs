import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageName, repository, versionFromTag } from '../lib/manifest.mjs';

const registry = 'https://registry.npmjs.org';
const endpoint = registry + '/@storifly%2fdesktop';
const reservationVersion = '0.0.0-bootstrap';
const reservationIntegrity = 'sha512-ykjkqDYzD3Vn1xeHusfPPEsP/uaPQ4nphBamTU4NhFhaprBTS2gh+tkDzoWp0gJGM4JK5bp2W+xdsgdLR6hl7A==';
const command = (executable, args) => execFileSync(executable, args, { stdio: 'inherit' });

async function jsonAt(url, gh = false) {
  const headers = gh && process.env.GH_TOKEN ? { Authorization: 'Bearer ' + process.env.GH_TOKEN } : {};
  const response = await fetch(url, { headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Cannot read publication metadata: HTTP ' + response.status);
  return response.json();
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function publishChannel({ operation, tag, archive, integrity, previous }, {
  read = jsonAt, run = command, wait = pause
} = {}) {
  const version = versionFromTag(tag);
  const bytes = await fs.readFile(archive);
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity) {
    throw new Error('The saved tarball differs from the native-tested package.');
  }
  const packageUrl = endpoint + '/' + version;
  const hasVerifiedProvenance = record => {
    if (!record) return false;
    const provenance = record.dist?.attestations?.provenance;
    if (record.name !== packageName || record.version !== version || record.dist?.integrity !== integrity ||
        (provenance && provenance.predicateType !== 'https://slsa.dev/provenance/v1')) {
      throw new Error('Published npm package identity or provenance differs.');
    }
    return Boolean(provenance);
  };
  if (operation === 'pilot') {
    let record = await read(packageUrl);
    let uploadError;
    if (!record) {
      // Upload the original tarball. npm computes its SRI on these exact bytes.
      try {
        await run('npm', ['publish', path.resolve(archive), '--access=public', '--tag=next', '--provenance', '--ignore-scripts', '--registry=' + registry]);
      } catch (error) {
        // A disconnected client can lose the response after the registry accepted the bytes.
        uploadError = error;
      }
      record = await read(packageUrl);
    }
    // npm can acknowledge the upload several minutes before serving the version and its provenance.
    const maxPolls = uploadError ? 8 : 60;
    for (let attempt = 0; !hasVerifiedProvenance(record); attempt++) {
      if (attempt === maxPolls) {
        if (!record && uploadError) throw uploadError;
        throw new Error('The npm version or its provenance is still unavailable. Wait for registry processing before retrying.');
      }
      await wait(uploadError ? 2000 : 10000);
      record = await read(packageUrl);
    }
    return;
  }

  if (operation !== 'promote' && operation !== 'rollback') throw new Error('Unknown publication operation.');
  if (version.includes('-')) throw new Error('Stable must point to a production version.');
  const expected = previous === 'none' ? null : 'v' + versionFromTag(previous);
  if (!hasVerifiedProvenance(await read(packageUrl))) throw new Error('The published npm version or its provenance is unavailable.');
  const channels = async () => {
    const pkg = await read(endpoint);
    const release = await read('https://api.github.com/repos/' + repository + '/releases/latest', true);
    const tags = pkg?.['dist-tags'];
    // npm also assigned latest to the first metadata-only publication. It contains no CLI.
    const initialReservation = operation === 'promote' && previous === 'none' &&
      tags?.latest === reservationVersion && tags.bootstrap === reservationVersion &&
      pkg.name === packageName && pkg.versions?.[reservationVersion]?.dist?.integrity === reservationIntegrity;
    return { npm: tags?.latest && !initialReservation ? 'v' + tags.latest : null, github: release?.tag_name ?? null };
  };
  const actual = await channels();
  if (![actual.npm, actual.github].every(current => current === expected || current === tag)) {
    throw new Error('Stable changed since approval. Inspect both current versions before retrying.');
  }
  if (actual.npm !== tag) await run('npm', ['dist-tag', 'add', packageName + '@' + version, 'latest', '--registry=' + registry]);
  if (actual.github !== tag) await run('gh', ['release', 'edit', tag, '--repo', repository, '--prerelease=false', '--latest']);
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await channels();
    if (current.npm === tag && current.github === tag) return;
    await wait(2000);
  }
  throw new Error('Stable channels have not converged. Retry against the same tested release.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [operation, tag, archive, integrity, previous] = process.argv.slice(2);
  await publishChannel({ operation, tag, archive, integrity, previous });
}
