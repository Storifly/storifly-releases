#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { deliver } from '../lib/download.mjs';

const usage = 'Usage: storifly install | download [--output DIRECTORY] | --version';
async function main(args) {
  if (!args.length || (args.length === 1 && ['--help', '-h'].includes(args[0]))) {
    console.log(usage);
    return;
  }
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
    console.log(version);
    return;
  }
  const [mode, flag, output] = args;
  if (!['download', 'install'].includes(mode) || (args.length !== 1 &&
      !(mode === 'download' && args.length === 3 && flag === '--output' && output))) throw new Error(usage);
  const manifest = JSON.parse(await readFile(new URL('../release-manifest.json', import.meta.url), 'utf8'));
  console.log(await deliver({ mode, version, manifest, output }));
}

main(process.argv.slice(2)).catch(error => {
  console.error('Storifly Desktop: ' + error.message);
  process.exitCode = 1;
});
