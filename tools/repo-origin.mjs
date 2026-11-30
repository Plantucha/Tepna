/* ════════════════════════════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * repo-origin.mjs — serve this checkout over http on a port the OS gives, in-process.
 *
 * WHY THIS EXISTS. Two headless tools (`resp-acc-headless.mjs`, `frozen-timeline-check.mjs`) took a
 * default origin of `http://127.0.0.1:8080` and expected someone to have started a server there. On
 * the rig, port 8080 belongs to the search service, which answers every bundle path with a 404.
 * Measured 2026-11-30 on origin/main 83cbd4932: `frozen-timeline-check.mjs` with no flag loaded nine
 * 404 pages, printed "0 of 9 surface(s) … opacity ~0" and exited 0. That is a clean-fleet verdict
 * about pages it never loaded. `resp-acc-headless.mjs` died 30 s later at `#folderInput` (board
 * #10418). A fixed port is a guess about the box; port 0 asks the box.
 *
 * The server and its two pure helpers moved here from `browser-lane.mjs`, which imports them back.
 *
 * API
 *   serveRepo({ root }) → Promise<{ base, port, close }>   listens on 127.0.0.1:0, never a fixed port
 *   refuseForeignPage(response, url) → string | null        null when the page is a 2xx answer
 * ════════════════════════════════════════════════════════════════════════════════════════════════ */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'));

export const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.edf': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

/* PURE, so the traversal refusal is testable without a socket. Returns an absolute path inside ROOT,
   or null. A served tree is the whole checkout, so `..` must not walk out of it: the suite only ever
   asks for paths it was built with, and a handler that trusts the URL is how a local dev server
   becomes a file-read primitive. */
export function resolveServedPath(urlPath, root = ROOT) {
  let p;
  try {
    p = decodeURIComponent(String(urlPath).split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  if (!p || p === '/') p = '/Dex-Test-Suite.html';
  if (p.indexOf('\0') >= 0) return null;
  const abs = normalize(join(root, p));
  if (abs !== root && !abs.startsWith(root + sep)) return null; // escaped the checkout
  return abs;
}

export function contentTypeFor(abs, types = TYPES) {
  const dot = abs.lastIndexOf('.');
  return (dot >= 0 && types[abs.slice(dot).toLowerCase()]) || 'application/octet-stream';
}

/* The server is unref'd, so it never holds a finished tool open. `close()` is still the clean exit. */
export function serveRepo({ root = ROOT } = {}) {
  const server = createServer((req, res) => {
    const abs = resolveServedPath(req.url, root);
    if (!abs) {
      res.writeHead(403).end('refused');
      return;
    }
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentTypeFor(abs), 'Cache-Control': 'no-store' });
    createReadStream(abs).pipe(res);
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address(); // ASK the OS which port it gave — never assume one is free
      server.unref();
      ok({ base: `http://127.0.0.1:${port}`, port, root, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

/* A page that is not a 2xx answer is not the page the tool came to measure. Playwright's `goto`
   resolves on a 404 and the DOM it leaves is the other server's error page, so every later read is
   about that page. The tool must stop here, with the URL and the status, before it reads anything. */
export function refuseForeignPage(response, url) {
  if (!response) return `no HTTP response for ${url}`;
  const s = response.status();
  if (s >= 200 && s < 300) return null;
  return `${url} answered HTTP ${s}, so the page is not this tree's file — another server may hold that port; omit the origin flag to serve this checkout on a free port`;
}
