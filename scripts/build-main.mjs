import { build } from 'esbuild';

const shared = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'pdfjs-dist'] };
await build({ ...shared, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...shared, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' });
