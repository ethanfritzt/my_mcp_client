import { access, readdir } from 'node:fs/promises';

await access('dist/src/index.js');
const entries = await readdir('dist');
const unexpected = entries.filter((entry) => entry !== 'src');

if (unexpected.length > 0) {
  throw new Error(`Unexpected production build output: ${unexpected.join(', ')}`);
}
