// The local review server. It listens on 127.0.0.1 only and serves one review session.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { buildResult, formatMarkdown, normalizeReview } from './review.mjs';
import { openThreads, reconcileDraft } from './rounds.mjs';
import { changesSince, keepSnapshot, takeSnapshot } from './snapshot.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
  "require-trusted-types-for 'script'; trusted-types 'none'";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const LINGER_MS = 5000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * @param {object} options
 * @param {object} options.model the diff model from `collect`
 * @param {(path: string) => Promise<string[] | null>} options.readNewSide
 * @param {boolean} [options.rebasing] the review was opened in the middle of a rebase
 * @param {() => Promise<{ model, readNewSide, rebasing }>} [options.recollect] reads the same change again, as it is by then
 * @param {number} [options.context] unchanged lines around each change
 * @param {{ summary: string, threads: object[], replies?: object[] }} options.agent
 * @param {object} options.store session store
 * @param {string} options.uiDir directory with the page's files
 * @param {number} options.port preferred port; the next free one is used when it is taken
 * @param {number} options.undoSeconds how long a submitted review can be taken back
 * @returns {Promise<{ id, port, url, sent: Promise<{result, markdown}>, closed: Promise<void>, close(): void }>}
 */
export async function startServer({ model, readNewSide, rebasing = false, recollect, context, agent, store, uiDir, port, undoSeconds, command }) {
  const token = randomBytes(16).toString('hex');
  const cookieSecret = randomBytes(24).toString('hex');
  const id = randomBytes(4).toString('hex');
  const undoMs = Math.round(undoSeconds * 1000);

  const assets = new Map();
  for (const entry of await readdir(uiDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !TYPES[path.extname(entry.name)]) continue;
    const abs = path.join(entry.parentPath ?? entry.path, entry.name);
    assets.set(`/${path.relative(uiDir, abs).split(path.sep).join('/')}`, abs);
  }

  let listenPort = 0;
  let phase = 'open'; // 'open' | 'submitted' | 'sent'
  let pending = null;
  let sendAt = 0;
  let sendTimer = null;
  let delivery = null; // the running delivery, from the first write until it succeeds or fails
  let lingerTimer = null;
  let lastError = '';
  let resolveSent;
  let resolveClosed;
  const sent = new Promise((resolve) => (resolveSent = resolve));
  const closed = new Promise((resolve) => (resolveClosed = resolve));

  // The page's state as last saved. A reload within this session must get it back as well.
  let { review: draft, parked } = await reconcileDraft(await store.readJson('draft.json'), model, agent, readNewSide);
  const hashesOf = ({ files }) => Object.fromEntries(files.map((f) => [f.path, f.hash]));
  let hashes = hashesOf(model);

  // Runs next to the start, so the link does not wait for it. Without a copy only the comparison is missing.
  const compare = () =>
    takeSnapshot(store.dir, model, readNewSide)
      .then(() => changesSince(store.dir, model, context))
      .catch(() => null);
  let since = compare();
  const saveDraft = async (review) => {
    await store.write('draft.json', { hashes, branch: model.branch, parked, ...review, savedAt: new Date().toISOString() });
    draft = review;
  };

  function status() {
    const body = { phase, error: lastError };
    if (phase === 'submitted') body.msLeft = Math.max(0, sendAt - Date.now());
    if (phase !== 'open') body.markdown = pending.markdown;
    return body;
  }

  /** Delivers the submitted review once. A call during a delivery waits for that one. */
  async function finalize() {
    if (phase !== 'submitted') return;
    delivery ??= deliver().finally(() => (delivery = null));
    await delivery;
  }

  async function deliver() {
    clearTimeout(sendTimer);
    try {
      await store.write('review.json', pending.result);
      await store.write('review.md', pending.markdown);
      // On disk, keep only what the next round needs: the open threads, and which unchanged files were already viewed.
      const { viewed } = pending.review;
      const threads = openThreads(pending.review);
      await store.write('draft.json', { hashes, branch: model.branch, parked, verdict: null, summary: '', viewed, threads });
    } catch (err) {
      phase = 'open';
      lastError = `The review could not be saved to ${store.dir}: ${err.message}`;
      return;
    }
    await since;
    await keepSnapshot(store.dir).catch(() => {});
    phase = 'sent';
    resolveSent({ result: pending.result, markdown: pending.markdown });
    // Stay up briefly so the page can confirm delivery, then end the session.
    lingerTimer = setTimeout(close, LINGER_MS);
  }

  // Once the page has been told the review is sent, nothing is left to serve.
  function endSoonIfSent() {
    if (phase !== 'sent') return;
    clearTimeout(lingerTimer);
    lingerTimer = setTimeout(close, 300);
  }

  function close() {
    clearTimeout(sendTimer);
    clearTimeout(lingerTimer);
    server.close(() => resolveClosed());
    server.closeAllConnections();
  }

  async function readBody(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) {
      throw new HttpError(415, 'Expected application/json.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request is too large.');
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpError(400, 'Request body is not valid JSON.');
    }
  }

  function send(res, statusCode, body, headers = {}) {
    const json = typeof body === 'object' && !Buffer.isBuffer(body);
    res.writeHead(statusCode, {
      'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': CSP,
      ...headers,
    });
    res.end(json ? JSON.stringify(body) : body);
  }

  /** Which files are different from what the page shows. During a rebase that began after the start, none are. */
  async function changedFiles() {
    const fresh = await recollect?.().catch(() => null);
    if (!fresh || (fresh.rebasing && !rebasing)) return { files: [], empty: false };
    const current = hashesOf(fresh.model);
    const paths = [...new Set([...Object.keys(hashes), ...Object.keys(current)])];
    return { files: paths.filter((p) => hashes[p] !== current[p]).sort(), empty: fresh.model.files.length === 0 };
  }

  /** Serves the change as it is now. Comments follow their code, and changed files are no longer viewed. */
  async function refresh() {
    const fresh = await recollect();
    if (fresh.rebasing && !rebasing) throw new HttpError(409, 'A rebase is in progress. Try again when it is done.');
    if (fresh.model.files.length === 0) throw new HttpError(409, 'Nothing is left to review: the change is gone.');
    const saved = { hashes, branch: model.branch, parked, ...draft };
    const next = await reconcileDraft(saved, fresh.model, { threads: [] }, fresh.readNewSide);
    await since; // two copies at once would mix
    if (phase !== 'open') throw new HttpError(409, 'The review is already submitted.');
    ({ model, readNewSide, rebasing = false } = fresh);
    ({ parked } = next);
    hashes = hashesOf(model);
    since = compare();
    draft = next.review; // the places of the threads belong to the new code, also when saving fails
    await saveDraft(next.review);
  }

  /** A page that is opened starts with the code as it is now. When that cannot be read, it gets what was there. */
  let freshening = null;
  async function freshen() {
    if (phase !== 'open' || !recollect) return;
    freshening ??= changedFiles()
      .then(({ files, empty }) => (files.length && !empty ? refresh() : null))
      .catch(() => {})
      .finally(() => (freshening = null));
    await freshening;
  }

  /** Lines in a tab with older code are not the lines of this code, so nothing from it may be saved. */
  function refuseOlder(body) {
    if (body?.hash === undefined || body.hash === model.hash) return;
    throw new HttpError(409, 'Newer code was loaded in another tab. Go on there, or reload this one.');
  }

  async function api(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case 'GET /api/review':
        await freshen();
        return send(res, 200, {
          id,
          undoSeconds,
          model,
          agentSummary: agent.summary,
          since: await since,
          draft,
          ...status(),
        });
      case 'GET /api/state': {
        send(res, 200, status());
        return endSoonIfSent();
      }
      case 'GET /api/changed':
        return send(res, 200, { ...(await changedFiles()), hash: model.hash });
      case 'POST /api/refresh': {
        await readBody(req);
        if (phase !== 'open' || !recollect) throw new HttpError(409, 'The review is already submitted.');
        await refresh();
        return send(res, 200, { ok: true });
      }
      case 'GET /api/file': {
        const lines = await readNewSide(url.searchParams.get('path') || '');
        if (!lines) throw new HttpError(404, 'This file has no readable text on the new side.');
        return send(res, 200, { lines });
      }
      case 'PUT /api/draft': {
        if (phase !== 'open') throw new HttpError(409, 'The review is already submitted.');
        const body = await readBody(req);
        refuseOlder(body);
        const review = normalizeReview(body, model);
        // The page sends no verdict until the reviewer picks one; keep that distinction.
        if (body?.verdict == null) review.verdict = null;
        await saveDraft(review);
        return send(res, 200, { ok: true });
      }
      case 'POST /api/submit': {
        if (phase !== 'open') throw new HttpError(409, 'The review is already submitted.');
        const body = await readBody(req);
        refuseOlder(body);
        const review = normalizeReview(body, model);
        const result = buildResult(review, model);
        pending = { review, result, markdown: formatMarkdown(result, command) };
        await saveDraft(review);
        phase = 'submitted';
        lastError = '';
        sendAt = Date.now() + undoMs;
        sendTimer = setTimeout(finalize, undoMs);
        return send(res, 200, status());
      }
      case 'POST /api/undo': {
        await readBody(req);
        if (phase !== 'submitted' || delivery) throw new HttpError(409, 'The review was already sent to the agent.');
        clearTimeout(sendTimer);
        phase = 'open';
        return send(res, 200, status());
      }
      case 'POST /api/send': {
        await readBody(req);
        if (phase === 'open') throw new HttpError(409, 'Submit the review first.');
        await finalize();
        send(res, 200, status());
        return endSoonIfSent();
      }
      default:
        throw new HttpError(404, 'Not found.');
    }
  }

  async function handle(req, res) {
    const host = req.headers.host;
    if (host !== `127.0.0.1:${listenPort}` && host !== `localhost:${listenPort}`) {
      throw new HttpError(403, 'Unexpected Host header.');
    }
    const url = new URL(req.url, `http://${host}`);

    if (req.method === 'GET' && url.pathname === '/api/ping') return send(res, 200, { app: 'difficode', id });

    if (req.method === 'GET' && url.pathname.startsWith('/open/')) {
      if (!sameSecret(url.pathname.slice('/open/'.length), token)) {
        throw new HttpError(403, 'This link is not valid for the running session. Use the link difficode printed last.');
      }
      // The token leaves the address bar here; the session continues on an HttpOnly cookie.
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': `dc_${listenPort}=${cookieSecret}; Path=/; HttpOnly; SameSite=Strict`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      return res.end();
    }

    if (url.pathname.startsWith('/api/')) {
      const cookie = new RegExp(`(?:^|;\\s*)dc_${listenPort}=([0-9a-f]+)`).exec(req.headers.cookie || '');
      if (!cookie || !sameSecret(cookie[1], cookieSecret)) {
        throw new HttpError(401, 'Open the link difficode printed in your terminal.');
      }
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== `http://${host}`) throw new HttpError(403, 'Cross-origin request refused.');
        const fetchSite = req.headers['sec-fetch-site'];
        if (fetchSite !== undefined && fetchSite !== 'same-origin') throw new HttpError(403, 'Cross-site request refused.');
      }
      return api(req, res, url);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    const asset = assets.get(url.pathname === '/' ? '/index.html' : url.pathname);
    if (!asset) throw new HttpError(404, 'Not found.');
    const ext = path.extname(asset);
    return send(res, 200, await readFile(asset), {
      'Content-Type': TYPES[ext],
      'Cache-Control': ext === '.woff2' ? 'max-age=86400' : 'no-store',
    });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const statusCode = err instanceof HttpError ? err.status : 500;
      if (statusCode === 500) console.error(`difficode: ${req.method} ${req.url} failed: ${err.stack || err}`);
      if (res.headersSent) return res.destroy();
      send(res, statusCode, { error: statusCode === 500 ? 'difficode hit an internal error. See the terminal.' : err.message });
    });
  });

  listenPort = await listen(server, port);
  return {
    id,
    port: listenPort,
    url: `http://127.0.0.1:${listenPort}/open/${token}`,
    sent,
    closed,
    close,
    /** For tests: the cookie a browser gets after opening the link. */
    cookie: `dc_${listenPort}=${cookieSecret}`,
  };
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      // Windows keeps ranges of ports for itself and answers EACCES.
      if (['EADDRINUSE', 'EACCES'].includes(err.code) && port !== 0) {
        port = 0;
        server.listen(0, '127.0.0.1');
      } else reject(err);
    };
    server.on('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve(server.address().port);
    });
  });
}
