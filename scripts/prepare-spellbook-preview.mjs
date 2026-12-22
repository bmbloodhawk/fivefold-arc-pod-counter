// Assemble an isolated local copy for QA. No publishing, network requests,
// or changes to the application's normal deck index or offline cache.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileReferencePairs } from '../client/deck-reference-pairs.mjs';

const [input, output] = process.argv.slice(2);
if (!input || !output || !output.endsWith('.mjs')) throw new Error('Expected catalog.json and an external preview.mjs path.');
const root = fileURLToPath(new URL('../', import.meta.url));
const destination = relative(root, resolve(output));
if (!isAbsolute(destination) && !destination.startsWith('..' + sep)) throw new Error('Keep the preview outside this checkout.');
if ((await stat(input)).size > 8 * 1024 * 1024) throw new Error('Catalog exceeds preview limit.');
const catalog = JSON.parse(await readFile(input, 'utf8'));
compileReferencePairs(catalog);
const { version, asOf, pairs } = catalog;
const index = await readFile(new URL('../client/deck-match-index.mjs', import.meta.url), 'utf8');
const appended = '\n// Commander Spellbook, https://commanderspellbook.com/ · local evaluation only\n'
  + 'export const spellbook = ' + JSON.stringify({ version, asOf, pairs }) + ';\n';
await writeFile(output, index + appended, { flag: 'wx' });
console.log({ asOf, candidates: pairs.length, extraBytes: Buffer.byteLength(appended) });
