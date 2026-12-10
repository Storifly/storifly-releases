import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
const [file, expected] = process.argv.slice(2);
if ('sha512-' + createHash('sha512').update(await fs.readFile(file)).digest('base64') !== expected) throw new Error('Tarball integrity check failed.');
