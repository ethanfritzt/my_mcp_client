import { chmod } from 'node:fs/promises';

await chmod('dist/src/index.js', 0o755);
