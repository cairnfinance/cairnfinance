import { build } from 'esbuild';
import { copyFile, cp, mkdir, rm } from 'node:fs/promises';

const projectId = process.env.WALLETCONNECT_PROJECT_ID?.trim() ?? '';
if (projectId && !/^[0-9a-f]{32}$/i.test(projectId)) {
  throw new Error('WALLETCONNECT_PROJECT_ID must be the 32-character WalletConnect Project ID.');
}

await rm('release', { recursive: true, force: true });
await mkdir('release/testnet', { recursive: true });
await mkdir('release/basket', { recursive: true });
await Promise.all([
  build({
    entryPoints: { testnet: 'testnet/app.js', basket: 'basket/page.js' },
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
  // The site's landing page sits at the root, and the app at /testnet/.
  copyFile('../landing/index.html', 'release/index.html'),
  cp('../landing/img', 'release/img', { recursive: true }),
  copyFile('testnet/index.html', 'release/testnet/index.html'),
  copyFile('testnet/style.css', 'release/testnet.css'),
  // Each basket has a stable public page at /basket/<id>.
  copyFile('basket/index.html', 'release/basket/index.html'),
  copyFile('basket/style.css', 'release/basket.css'),
  copyFile('waitlist/waitlist.js', 'release/waitlist.js'),
  copyFile('favicon.svg', 'release/favicon.svg'),
]);
