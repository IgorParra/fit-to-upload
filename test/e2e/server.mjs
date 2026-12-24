// Local server for the fake upload site. /strict serves the same page with a strict CSP and COEP.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const root = new URL('./site/', import.meta.url).pathname;
const demoRoot = new URL('../../demo/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

export function startServer(port = 0) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/upload' && req.method === 'POST') {
      const limit = Number(url.searchParams.get('limit') || 5e6);
      let size = 0;
      for await (const chunk of req) size += chunk.length;
      res.writeHead(size > limit ? 413 : 200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ size }));
    }
    const strict = url.pathname === '/strict';
    const file = url.pathname === '/' || strict ? 'page.html' : url.pathname.slice(1);
    try {
      const body = file.startsWith('demo/') ? await readFile(join(demoRoot, file.slice(5))) : await readFile(join(root, file));
      const headers = { 'content-type': types[extname(file)] ?? 'application/octet-stream' };
      if (strict) {
        headers['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'";
        headers['cross-origin-embedder-policy'] = 'require-corp';
        headers['cross-origin-opener-policy'] = 'same-origin';
      }
      res.writeHead(200, headers);
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
