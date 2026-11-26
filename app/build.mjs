import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';

const projectId = process.env.WALLETCONNECT_PROJECT_ID?.trim() ?? '';
if (projectId && !/^[0-9a-f]{32}$/i.test(projectId)) {
  throw new Error('WALLETCONNECT_PROJECT_ID must be the 32-character WalletConnect Project ID.');
}

await rm('release', { recursive: true, force: true });
await mkdir('release/testnet', { recursive: true });
await Promise.all([
  build({
    entryPoints: { testnet: 'testnet/app.js' },
    define: { 'process.env.WALLETCONNECT_PROJECT_ID': JSON.stringify(projectId) },
    inject: ['testnet/browser-buffer.js'],
    bundle: true,
    splitting: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    outdir: 'release',
    chunkNames: 'chunks/[name]-[hash]',
  }),
  copyFile('testnet/index.html', 'release/index.html'),
  copyFile('testnet/index.html', 'release/testnet/index.html'),
  copyFile('testnet/style.css', 'release/testnet.css'),
  copyFile('favicon.svg', 'release/favicon.svg'),
]);
