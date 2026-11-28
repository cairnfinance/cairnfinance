import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.CAIRN_PORT ?? 3001);
const host = '127.0.0.1';
const authority = host + ':' + port;
const origin = 'http://' + authority;
const release = new URL('./release/', import.meta.url);
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/testnet/', ['testnet/index.html', 'text/html; charset=utf-8']],
  ['/testnet.css', ['testnet.css', 'text/css; charset=utf-8']],
  ['/testnet.js', ['testnet.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/img/sky.webp', ['img/sky.webp', 'image/webp']],
  ['/img/og.png', ['img/og.png', 'image/png']],
]);

function reject(response, code, message) {
  response.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(message);
}

await stat(new URL('testnet.js', release));
createServer(async (request, response) => {
  if (request.headers.host !== authority) return reject(response, 403, 'Invalid local host.');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    return reject(response, 405, 'Method not allowed.');
  }

  try {
    const path = new URL(request.url, origin).pathname;
    if (path === '/testnet') {
      response.writeHead(308, { Location: '/testnet/', 'Cache-Control': 'no-store' });
      return response.end();
    }
    const file = files.get(path) ?? (/^\/chunks\/[\w-]+\.js$/.test(path) ? [path.slice(1), 'text/javascript; charset=utf-8'] : null);
    if (!file) return reject(response, 404, 'Page not found.');
    const [name, type] = file;
    const data = await readFile(new URL(name, release));
    response.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    response.end(request.method === 'GET' ? data : undefined);
  } catch {
    reject(response, 500, 'The Cairn release could not be loaded.');
  }
}).listen(port, host, () => console.log('Cairn Testnet release on ' + origin));
