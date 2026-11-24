import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('release/testnet', { recursive: true });
await Promise.all([
  build({
    entryPoints: ['testnet/app.js'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    outfile: 'release/testnet.js',
  }),
  copyFile('testnet/index.html', 'release/index.html'),
  copyFile('testnet/index.html', 'release/testnet/index.html'),
  copyFile('testnet/style.css', 'release/testnet.css'),
  copyFile('favicon.svg', 'release/favicon.svg'),
]);
