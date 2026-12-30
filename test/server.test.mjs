import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';
import { openStore } from '../src/store.mjs';

const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const model = {
  repo: 'demo',
  branch: 'main',
  compare: { from: 'HEAD', to: 'working tree' },
  hash: 'm',
  additions: 1,
  deletions: 0,
  files: [{ path: 'a.kt', hash: 'h-a', status: 'modified', hunks: [] }],
};
const review = {
  verdict: 'changes',
  summary: 'Please fix.',
  viewed: ['a.kt'],
  threads: [{ id: 't1', path: 'a.kt', start: null, end: null, comments: [{ id: 'c1', author: 'you', body: 'Rename this.', at: 1 }] }],
};

let dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'difficode-test-'));
});
after(() => rm(dir, { recursive: true, force: true, maxRetries: 10 }));

/** The store in a git directory of that name. A second session finds what the first one left. */
async function storeIn(name) {
  await mkdir(path.join(dir, name), { recursive: true });
  return openStore(path.join(dir, name));
}

async function start(name, undoSeconds, wrapStore = (store) => store) {
  const store = wrapStore(await storeIn(name));
  const server = await startServer({
    model,
    readNewSide: async (p) => (p === 'a.kt' ? ['one', 'two'] : null),
    agent: { summary: 'What I did.', threads: [] },
    store,
    uiDir: UI_DIR,
    port: 0,
    undoSeconds,
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const request = (method, url, body, headers = {}) =>
    fetch(origin + url, {
      method,
      redirect: 'manual',
      headers: { Cookie: server.cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { server, store, origin, request };
}

test('only the printed link opens the session', async () => {
  const { server, origin, request } = await start('auth', 60);
  try {
    assert.equal((await fetch(`${origin}/api/review`)).status, 401, 'no cookie');
    assert.equal((await request('GET', '/api/review', undefined, { Cookie: `dc_${server.port}=${'0'.repeat(48)}` })).status, 401);
    assert.equal((await fetch(`${origin}/open/${'0'.repeat(32)}`, { redirect: 'manual' })).status, 403, 'wrong token');

    const opened = await fetch(server.url, { redirect: 'manual' });
    assert.equal(opened.status, 302);
    assert.equal(opened.headers.get('location'), '/');
    const cookie = opened.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly; SameSite=Strict$/);
    assert.equal(cookie.split(';')[0], server.cookie);

    const loaded = await request('GET', '/api/review');
    assert.equal(loaded.status, 200);
    assert.match(loaded.headers.get('content-security-policy'), /default-src 'none'/);
    const data = await loaded.json();
    assert.deepEqual([data.phase, data.agentSummary, data.draft.verdict], ['open', 'What I did.', null]);

    assert.equal((await request('PUT', '/api/draft', review, { Origin: 'http://evil.example' })).status, 403, 'cross-origin write');
    assert.equal((await request('PUT', '/api/draft', review, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await request('POST', '/api/undo', undefined, { 'Content-Type': 'text/plain' })).status, 415);
    // fetch does not let a caller set Host, so this one goes through node:http.
    const rebound = await new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: server.port, path: '/api/review', headers: { Host: 'evil.example', Cookie: server.cookie } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });
    assert.equal(rebound, 403, 'a page on another host name cannot reach the API through DNS rebinding');

    assert.deepEqual((await (await request('GET', '/api/file?path=a.kt')).json()).lines, ['one', 'two']);
    assert.equal((await request('GET', '/api/file?path=../../etc/passwd')).status, 404);
    assert.equal((await fetch(`${origin}/../src/server.mjs`)).status, 404);
    assert.equal((await fetch(`${origin}/`)).status, 200, 'the page itself holds no secrets');
  } finally {
    server.close();
    await server.closed;
  }
});

test('only the secret of the link can end the session, and a review on its way still gets stored', async (t) => {
  let go;
  const held = new Promise((resolve) => (go = resolve));
  const slow = (store) => ({ ...store, write: async (name, content) => (name === 'review.json' && (await held), store.write(name, content)) });
  const { server, store, origin, request } = await start('stop', 60, slow);
  t.after(() => server.close());
  const stop = (headers) => fetch(`${origin}/api/stop`, { method: 'POST', headers });
  assert.equal((await stop({})).status, 403);
  assert.equal((await stop({ 'X-Difficode-Token': '0'.repeat(32) })).status, 403);
  assert.equal((await request('POST', '/api/stop', {})).status, 403, 'the cookie of the page is not enough');
  await request('POST', '/api/submit', review);
  const sending = request('POST', '/api/send', {}).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await stop({ 'X-Difficode-Token': server.url.split('/').at(-1) })).status, 200);
  go();
  await Promise.all([server.closed, sending]);
  assert.match(await store.readText('review.md'), /Rename this\./);
});

test('a draft is saved and comes back in the next session', async () => {
  const first = await start('draft', 60);
  assert.equal((await first.request('PUT', '/api/draft', { ...review, verdict: null })).status, 200);
  const reloaded = await (await first.request('GET', '/api/review')).json();
  assert.equal(reloaded.draft.threads[0].comments[0].body, 'Rename this.', 'a reload in the same session sees the draft');
  first.server.close();
  await first.server.closed;

  const second = await start('draft', 60);
  try {
    const { draft } = await (await second.request('GET', '/api/review')).json();
    assert.deepEqual(draft.viewed, ['a.kt']);
    assert.equal(draft.verdict, null, 'an unchosen verdict stays unchosen');
    assert.equal(draft.threads[0].comments[0].body, 'Rename this.');
  } finally {
    second.server.close();
    await second.server.closed;
  }
});

test('a verdict that was only suggested is open again after Undo, and still what is sent', async () => {
  const { server, request } = await start('guessed', 60);
  const verdicts = async () => {
    const page = await (await request('GET', '/api/review')).json();
    return [page.draft.verdict, page.verdict];
  };
  await request('POST', '/api/submit', { ...review, verdict: 'approve', guessed: true });
  assert.deepEqual(await verdicts(), [null, 'approve'], 'a page that is loaded again knows both');
  await request('POST', '/api/undo', {});
  assert.deepEqual(await verdicts(), [null, undefined]);
  await request('POST', '/api/submit', { ...review, verdict: 'approve', guessed: true });
  await request('POST', '/api/send', {});
  assert.equal((await server.sent).result.verdict, 'approve');
  await server.close();
});

test('a review submitted while the session is being ended stays as a draft, and nothing runs on', async () => {
  let release;
  let started;
  const held = new Promise((resolve) => (release = resolve));
  const writing = new Promise((resolve) => (started = resolve));
  const { server, store, request } = await start('ending', 0.1, (real) => ({
    ...real,
    async write(name, content) {
      if (name === 'draft.json') {
        started();
        await held;
      }
      return real.write(name, content);
    },
  }));
  const submitted = request('POST', '/api/submit', review).catch(() => null);
  await writing;
  const closed = server.close();
  release();
  await closed;
  await submitted;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(await store.readText('review.md'), null, 'not sent behind the back of the agent');
  assert.equal((await store.readJson('draft.json')).summary, 'Please fix.');
});

test('submit can be undone, and is sent once the undo window passes', async () => {
  const { server, store, request } = await start('flow', 0.3);
  assert.equal((await request('POST', '/api/send', {})).status, 409, 'nothing submitted yet');

  let state = await (await request('POST', '/api/submit', review)).json();
  assert.equal(state.phase, 'submitted');
  assert.ok(state.msLeft > 0 && state.msLeft <= 300);
  assert.match(state.markdown, /# Code review: changes requested/);
  assert.equal((await request('PUT', '/api/draft', review)).status, 409, 'no edits while submitted');

  state = await (await request('POST', '/api/undo', {})).json();
  assert.equal(state.phase, 'open');
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal((await (await request('GET', '/api/state')).json()).phase, 'open', 'an undone review is not sent later');
  assert.equal(await store.readText('review.md'), null);

  await request('POST', '/api/submit', { ...review, summary: 'Second try.' });
  const sent = await server.sent;
  assert.equal(sent.result.summary, 'Second try.');
  assert.equal(sent.result.threads[0].comments[0].body, 'Rename this.');
  assert.equal(await store.readText('review.md'), sent.markdown);
  assert.deepEqual((await store.readJson('review.json')).files.notViewed, []);
  const kept = await store.readJson('draft.json');
  assert.deepEqual([kept.viewed, kept.verdict, kept.summary], [['a.kt'], null, ''], 'the next round starts without a verdict and a summary');
  assert.deepEqual(kept.threads.map((t) => [t.id, t.comments[0].sent]), [['t1', true]], 'the open thread carries to the next round');

  assert.equal((await (await request('GET', '/api/state')).json()).phase, 'sent');
  assert.equal((await request('POST', '/api/undo', {})).status, 409, 'too late to undo');
  await server.closed;
});

test('send now skips the rest of the undo window', async () => {
  const { server, request } = await start('now', 60);
  await request('POST', '/api/submit', review);
  const state = await (await request('POST', '/api/send', {})).json();
  assert.equal(state.phase, 'sent');
  assert.equal((await server.sent).result.verdict, 'changes');
  await server.closed;
});

test('undo is refused while the review is being delivered', async () => {
  let release;
  let reached;
  const released = new Promise((resolve) => (release = resolve));
  const writing = new Promise((resolve) => (reached = resolve));
  let writes = 0;
  const { server, request } = await start('race', 60, (store) => ({
    ...store,
    async write(name, content) {
      if (name === 'review.json') {
        writes++;
        reached();
        await released;
      }
      return store.write(name, content);
    },
  }));
  try {
    await request('POST', '/api/submit', review);
    const sending = request('POST', '/api/send', {});
    await writing;
    const undo = await request('POST', '/api/undo', {});
    const again = request('POST', '/api/send', {});
    release();

    assert.equal(undo.status, 409, 'the page must not say "undone" for a review the agent receives');
    assert.equal((await (await sending).json()).phase, 'sent');
    assert.equal((await (await again).json()).phase, 'sent');
    assert.equal(writes, 1, 'a second send joins the delivery instead of starting another');
  } finally {
    server.close();
    await server.closed;
  }
});

test('a review that cannot be saved goes back to the reviewer with the reason', async () => {
  const full = (store) => ({
    ...store,
    write: (name, content) => (name === 'review.json' || name === 'review.md' ? Promise.reject(new Error('disk full')) : store.write(name, content)),
  });
  const { server, request } = await start('full', 60, full);
  try {
    assert.equal((await request('POST', '/api/submit', review)).status, 200);
    const state = await (await request('POST', '/api/send', {})).json();
    assert.equal(state.phase, 'open');
    assert.match(state.error, /could not be saved .* disk full/);
  } finally {
    await server.close();
  }
});

test('requests it does not understand get a clear answer', async () => {
  const { server, origin, request } = await start('odd', 60);
  try {
    assert.equal((await request('GET', '/api/nothing')).status, 404);
    const broken = await fetch(`${origin}/api/draft`, { method: 'PUT', headers: { Cookie: server.cookie, 'Content-Type': 'application/json' }, body: '{ half' });
    assert.equal(broken.status, 400);
    assert.match(await broken.text(), /not valid JSON/);
  } finally {
    await server.close();
  }
});

test('a port that is taken is replaced by a free one', async () => {
  const other = http.createServer();
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const { port } = other.address();
  const server = await startServer({ model, readNewSide: async () => null, agent: { summary: '', threads: [] }, store: await storeIn('port'), uiDir: UI_DIR, port, undoSeconds: 60 });
  try {
    assert.notEqual(server.port, port);
    assert.equal((await fetch(`http://127.0.0.1:${server.port}/api/ping`)).status, 200);
  } finally {
    await server.close();
    other.close();
  }
});

test('a port the system refuses is replaced too, and another error is reported', async (t) => {
  const { listen } = net.Server.prototype;
  const refuse = (code) =>
    t.mock.method(net.Server.prototype, 'listen', function (port, ...rest) {
      if (port === 0) return listen.call(this, port, ...rest);
      this.once('listening', rest.at(-1)); // as the real one does before it fails
      process.nextTick(() => this.emit('error', Object.assign(new Error(code), { code })));
      return this;
    });
  const options = { model, readNewSide: async () => null, agent: { summary: '', threads: [] }, store: await storeIn('refused'), uiDir: UI_DIR, port: 7433, undoSeconds: 0 };
  refuse('EACCES');
  const server = await startServer(options);
  assert.ok(server.port > 0 && server.port !== 7433);
  assert.ok((await fetch(`http://127.0.0.1:${server.port}/api/ping`)).ok);
  server.close();
  refuse('EADDRNOTAVAIL');
  await assert.rejects(startServer(options), /EADDRNOTAVAIL/);
});

test('a page that is opened gets the code as it is now, and an older tab cannot save over it', async () => {
  const state = (hash, lines) => ({
    model: { ...model, hash, files: lines ? [{ path: 'a.kt', hash, status: 'added', hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: lines.length, rows: lines.map((s, i) => ({ t: 'add', n: i + 1, s })) }] }] : [] },
    readNewSide: async () => lines,
  });
  let now = state('h1', ['one', 'two']);
  const store = await storeIn('fresh');
  const server = await startServer({ ...now, recollect: async () => now ?? Promise.reject(new Error('busy')), agent: { summary: '', threads: [] }, store, uiDir: UI_DIR, port: 0, undoSeconds: 60 });
  const request = (method, url, body) =>
    fetch(`http://127.0.0.1:${server.port}${url}`, { method, headers: { Cookie: server.cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const open = async () => (await request('GET', '/api/review')).json();
  const at = { side: 'new', line: 2 };
  const threads = [{ id: 't1', path: 'a.kt', start: at, end: at, quote: [{ t: 'add', s: 'two' }], comments: [{ id: 'c1', author: 'you', body: 'Why?', at: 1 }] }];
  try {
    assert.equal((await request('PUT', '/api/draft', { hash: 'h1', threads })).status, 200);
    now = state('h2', ['zero', 'one', 'two']);
    for (const page of await Promise.all([open(), open()])) assert.deepEqual([page.model.hash, page.draft.threads[0].end.line], ['h2', 3]);
    const { revision, ...changed } = await (await request('GET', '/api/changed')).json();
    assert.deepEqual(changed, { files: [], empty: false, hash: 'h2' });
    assert.equal(revision, (await open()).revision);

    for (const [method, url] of [['PUT', '/api/draft'], ['POST', '/api/submit']]) {
      const refused = await request(method, url, { hash: 'h1', verdict: 'approve', threads: [] });
      assert.equal(refused.status, 409, url);
      assert.match((await refused.json()).error, /Newer code was loaded in another tab/);
    }
    assert.equal((await open()).draft.threads[0].end.line, 3, 'nothing was saved over it');

    for (const other of [null, state('h3', null), { ...state('h3', ['x']), rebasing: true }]) {
      now = other;
      assert.equal((await open()).model.hash, 'h2', 'without new code to show, the page still opens');
    }
    now = state('h2', ['zero', 'one', 'two']);
    assert.equal((await request('POST', '/api/submit', { hash: 'h2', verdict: 'approve', threads: [] })).status, 200);
    now = state('h4', ['four']);
    assert.equal((await open()).model.hash, 'h2', 'a submitted review stays what it was');
  } finally {
    server.close();
    await server.closed;
  }
});

test('the page can ask what changed meanwhile, and load it with its comments in place', async () => {
  const file = (path, hash, lines) => ({ path, hash, status: 'added', hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: lines.length, rows: lines.map((s, i) => ({ t: 'add', n: i + 1, s })) }] });
  const state = (hash, lines) => ({ model: { ...model, hash, files: lines ? [file('a.kt', hash, lines)] : [] }, readNewSide: async () => lines });
  let now = state('h1', ['one', 'two']);
  const store = await storeIn('refresh');
  const server = await startServer({ ...now, recollect: async () => now ?? Promise.reject(new Error('rebase')), agent: { summary: '', threads: [] }, store, uiDir: UI_DIR, port: 0, undoSeconds: 60 });
  const request = (method, url, body) =>
    fetch(`http://127.0.0.1:${server.port}${url}`, { method, headers: { Cookie: server.cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const changed = async () => {
    const { revision, ...rest } = await (await request('GET', '/api/changed')).json();
    assert.match(revision, /^[0-9a-f]{16}$/);
    return rest;
  };
  try {
    assert.deepEqual(await changed(), { files: [], empty: false, hash: 'h1' });
    const at = { side: 'new', line: 2 };
    const thread = { id: 't1', path: 'a.kt', start: at, end: at, quote: [{ t: 'add', s: 'two' }], comments: [{ id: 'c1', author: 'you', body: 'Why?', at: 1 }] };
    await request('PUT', '/api/draft', { verdict: null, viewed: ['a.kt'], threads: [thread] });

    now = state('h2', ['zero', 'one', 'two']);
    assert.deepEqual(await changed(), { files: ['a.kt'], empty: false, hash: 'h1' });
    const stale = await request('GET', '/api/file?path=a.kt');
    assert.deepEqual([stale.status, (await stale.json()).error], [409, 'it was changed. Load the new code first.'], 'its lines are not those on the page');
    assert.equal((await request('POST', '/api/refresh', {})).status, 200);
    const { model: fresh, draft } = await (await request('GET', '/api/review')).json();
    assert.deepEqual([fresh.hash, draft.viewed, draft.threads[0].end.line], ['h2', [], 3]);
    assert.deepEqual(await changed(), { files: [], empty: false, hash: 'h2' });

    now = null;
    assert.deepEqual(await changed(), { files: [], empty: false, hash: 'h2' }, 'git being busy is not a change');
    now = { ...state('h3', null), rebasing: true };
    assert.deepEqual(await changed(), { files: [], empty: false, hash: 'h2' }, 'neither is a rebase on its way');
    const refused = await request('POST', '/api/refresh', {});
    assert.deepEqual([refused.status, (await refused.json()).error], [409, 'A rebase is in progress. Try again when it is done.']);
    now = state('h3', null);
    assert.deepEqual(await changed(), { files: ['a.kt'], empty: true, hash: 'h2' });
    assert.equal((await request('POST', '/api/refresh', {})).status, 409);
    assert.equal((await (await request('GET', '/api/review')).json()).model.hash, 'h2', 'the review stays as it was');
    await request('POST', '/api/submit', { verdict: 'approve', threads: [] });
    assert.equal((await request('POST', '/api/refresh', {})).status, 409);
  } finally {
    server.close();
    await server.closed;
  }
});

const noted = (id) => ({ id, path: 'a.kt', start: null, end: null, comments: [{ id: `c-${id}`, author: 'you', body: id, at: 1 }] });

test('a tab cannot overwrite comments it has not seen', async () => {
  const { server, store, request } = await start('tabs', 60);
  const load = async () => (await request('GET', '/api/review')).json();
  const save = (tab, revision, ...ids) => request('PUT', '/api/draft', { tab, revision, hash: 'm', threads: ids.map(noted) });
  let last;
  try {
    const { revision } = await load();
    const saved = await save('A', revision, 'a1');
    assert.equal(saved.status, 200);
    const next = (await saved.json()).revision;
    assert.notEqual(next, revision);
    for (const refused of [await save('B', revision, 'b1'), await request('POST', '/api/submit', { tab: 'B', revision, verdict: 'approve', threads: [] })]) {
      assert.equal(refused.status, 409);
      assert.match((await refused.json()).error, /went on in another tab/);
    }
    assert.equal((await save('A', revision, 'a1', 'a2')).status, 200, 'the tab that saved last, when it did not hear back');
    last = await load();
    assert.deepEqual(last.draft.threads.map((t) => t.id), ['a1', 'a2']);
    assert.equal((await save('B', last.revision, 'a1', 'a2', 'b1')).status, 200, 'after loading them it may');
    last = await load();
  } finally {
    await server.close();
  }

  // The same review in a new session: a tab that was open all the time can still save what it could not.
  const again = await start('tabs', 60);
  try {
    assert.equal((await again.request('PUT', '/api/draft', { tab: 'B', revision: last.revision, hash: 'm', threads: ['a1', 'a2', 'b1', 'b2'].map(noted) })).status, 200);
  } finally {
    await again.server.close();
  }
  const { revision } = await store.readJson('draft.json');
  const agent = { summary: '', threads: [{ ...noted('n'), comments: [{ id: 'c', author: 'agent', body: 'New note.', at: 0 }] }] };
  const other = await startServer({ model, readNewSide: async () => null, agent, store, uiDir: UI_DIR, port: 0, undoSeconds: 60 });
  try {
    const refused = await fetch(`http://127.0.0.1:${other.port}/api/draft`, { method: 'PUT', headers: { Cookie: other.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, threads: [] }) });
    assert.equal(refused.status, 409, 'it does not know the note that came with the new session');
  } finally {
    await other.close();
  }
});

test('a comment that is too long is refused with the reason, not cut', async () => {
  const { server, request } = await start('long', 60);
  const long = { ...review, threads: [{ ...review.threads[0], comments: [{ id: 'c1', author: 'you', body: 'x'.repeat(20_001) }] }] };
  try {
    for (const [method, url] of [['PUT', '/api/draft'], ['POST', '/api/submit']]) {
      const refused = await request(method, url, long);
      assert.equal(refused.status, 413);
      assert.match((await refused.json()).error, /^A comment on a\.kt is longer than 20,000 characters/);
    }
  } finally {
    await server.close();
  }
});

test('two submits at once are one, and its undo leaves no timer behind', async () => {
  const { server, request } = await start('twice', 0.6);
  try {
    const both = await Promise.all([request('POST', '/api/submit', review), request('POST', '/api/submit', review)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await request('POST', '/api/undo', {})).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal((await request('POST', '/api/submit', review)).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 350)); // the first one would have been sent by now
    assert.equal((await (await request('GET', '/api/state')).json()).phase, 'submitted');
  } finally {
    await server.close();
  }
});

test('a review on its way is delivered even when the session is ended right then', async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const { server, store, request } = await start('ending', 60, (inner) => ({
    ...inner,
    write: async (name, content) => {
      if (name === 'review.md') await held;
      return inner.write(name, content);
    },
  }));
  await request('POST', '/api/submit', review);
  const sending = request('POST', '/api/send', {}).catch(() => null); // the page may not hear back
  while ((await store.readText('review.json')) === null) await new Promise((resolve) => setTimeout(resolve, 5));
  const closing = server.close();
  release();
  const outcome = await Promise.race([server.sent, server.closed.then(() => null)]);
  assert.equal(outcome?.result.verdict, 'changes');
  await Promise.all([closing, sending]);
});

test('an address that is none gets an answer', async () => {
  const { server } = await start('address', 60);
  try {
    const status = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.port, path: '//' }, (res) => resolve(res.resume().statusCode)).on('error', reject);
    });
    assert.equal(status, 400);
  } finally {
    await server.close();
  }
});
