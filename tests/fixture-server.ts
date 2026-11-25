import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fixturePage } from './fixtures.js';
import { corpus } from './corpus.js';

/** Test-only server. Caller owns close(); no external interface is bound. */
export async function startFixtureServer(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405).end();
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const id = url.searchParams.get('id');
    const variant = url.searchParams.get('variant');
    const row = corpus.find((candidate) => candidate.id === id);
    if (url.pathname !== '/' || !row || !variant || !row.variants.includes(variant)) {
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Unknown synthetic fixture');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fixturePage(row.id, variant).html);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      if (!server.listening) { resolve(); return; }
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
