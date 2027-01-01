import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'difficode.mjs');

let tmp;
before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'difficode-cli-')));
});
after(() => rm(tmp, { recursive: true, force: true, maxRetries: 10 }));

/** A repository with one commit; `changed` adds an uncommitted edit on line 2 of a.txt. */
async function makeRepo(name, { changed = true } = {}) {
  const repo = path.join(tmp, name);
  await mkdir(path.join(repo, 'sub'), { recursive: true });
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  if (changed) await writeFile(path.join(repo, 'a.txt'), 'one\nTWO\nthree\n');
  return repo;
}

function start(cwd, ...args) {
  return startWith(process.env, cwd, ...args);
}
function startWith(env, cwd, ...args) {
  const child = spawn(process.execPath, [BIN, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = { child, stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (s) => (run.stdout += s));
  child.stderr.setEncoding('utf8').on('data', (s) => (run.stderr += s));
  run.done = new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout: run.stdout, stderr: run.stderr })));
  return run;
}
const cli = (cwd, ...args) => start(cwd, ...args).done;

async function linkFrom(run) {
  for (let i = 0; i < 200; i++) {
    const m = /http:\/\/127\.0\.0\.1:\d+\/open\/[0-9a-f]+/.exec(run.stderr);
    if (m) return m[0];
    if (run.child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no link was printed: ${run.stderr}`);
}

/** Does what the page does: opens the link, comments on line 2 and sends the review. */
async function reviewAt(link, changes = {}) {
  const { origin } = new URL(link);
  const opened = await fetch(link, { redirect: 'manual' });
  const headers = { Cookie: opened.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
  const data = await (await fetch(`${origin}/api/review`, { headers })).json();
  const line = { side: 'new', line: 2 };
  const review = {
    verdict: 'changes',
    summary: 'Nearly there.',
    viewed: ['a.txt'],
    threads: [
      ...data.draft.threads,
      {
        id: 't1',
        path: 'a.txt',
        start: line,
        end: line,
        quote: [{ t: 'add', s: 'TWO' }],
        comments: [{ id: 'c1', author: 'you', body: 'Why capitals?', at: 1 }],
      },
    ],
    ...changes,
  };
  const post = (url, body) => fetch(origin + url, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post('/api/submit', review)).status, 200);
  assert.equal((await (await post('/api/send', {})).json()).phase, 'sent');
  return data;
}

test('--version matches package.json and --help lists the commands', async () => {
  const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(await cli(tmp, '--version'), { code: 0, stdout: `${version}\n`, stderr: '' });
  const help = await cli(tmp, '-h');
  assert.equal(help.code, 0);
  for (const word of ['difficode wait', 'difficode stop', 'difficode clean', '--staged', '--detach']) assert.ok(help.stdout.includes(word), word);
});

test('exit codes tell bad usage, no change and no session apart', async () => {
  const clean = await makeRepo('clean', { changed: false });
  const nothing = await cli(clean);
  assert.equal(nothing.code, 1);
  assert.match(nothing.stderr, /nothing to review/);

  for (const args of [['--nope'], ['--format', 'xml'], ['--port', 'abc'], ['a', 'b'], ['no-such-branch'], ['--staged', 'main']]) {
    const bad = await cli(clean, ...args);
    assert.equal(bad.code, 2, args.join(' '));
    assert.doesNotMatch(bad.stderr, /unexpected error/, args.join(' '));
  }
  const outside = await cli(tmp);
  assert.equal(outside.code, 2);
  assert.match(outside.stderr, /not inside a git repository/);

  assert.equal((await cli(clean, 'wait')).code, 4);
  assert.equal((await cli(clean, 'stop')).code, 4);
});

test('the review is printed on stdout once it is sent, and nothing else is', async () => {
  const repo = await makeRepo('foreground');
  const run = start(path.join(repo, 'sub'), '--port', '0');
  await reviewAt(await linkFrom(run));
  const { code, stdout } = await run.done;
  assert.equal(code, 0);
  assert.ok(stdout.startsWith('# Code review: changes requested\n'), stdout);
  assert.match(stdout, /### 1\. `a\.txt` line 2\n\nThread `t1`\n\n```diff\n\+TWO\n```\n\n- \*\*Reviewer:\*\* Why capitals\?/);
});

test('--format json prints the structured review', async () => {
  const repo = await makeRepo('json');
  const run = start(repo, '--port', '0', '--format', 'json');
  await reviewAt(await linkFrom(run));
  const result = JSON.parse((await run.done).stdout);
  assert.deepEqual([result.verdict, result.summary, result.threads[0].path], ['changes', 'Nearly there.', 'a.txt']);
});

test('--detach returns the link, wait prints the review, with the agent input shown', async () => {
  const repo = await makeRepo('detach');
  await writeFile(path.join(tmp, 'summary.md'), 'Shouting now.\n');
  await writeFile(path.join(tmp, 'notes.json'), JSON.stringify([{ path: 'a.txt', line: 2, body: 'On purpose.' }]));
  try {
    const started = await cli(repo, '--detach', '--port', '0', '--summary', '@../summary.md', '--notes', '../notes.json', '--context', '0');
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, /^http:\/\/127\.0\.0\.1:\d+\/open\/[0-9a-f]{32}\n$/, 'stdout is the link alone');

    const early = await cli(repo, 'wait', '--timeout', '0');
    assert.equal(early.code, 3);
    assert.ok(early.stderr.includes(started.stdout.trim()), 'the link is repeated while waiting');

    const waiting = start(repo, 'wait', '--timeout', '30');
    const data = await reviewAt(started.stdout.trim());
    assert.equal(data.agentSummary, 'Shouting now.');
    assert.equal(data.model.files[0].hunks[0].rows.length, 2, 'every option reaches the background session');
    assert.equal(data.draft.threads[0].comments[0].body, 'On purpose.');
    const { code, stdout } = await waiting.done;
    assert.equal(code, 0);
    assert.match(stdout, /Why capitals\?/);
    assert.match(stdout, /1 of your notes got no reply/);
  } finally {
    await cli(repo, 'stop');
  }
});

test('open threads come back in the next round with the answers of the agent', async () => {
  const repo = await makeRepo('rounds');
  const answers = path.join(tmp, 'answers.json');
  const round = async (...args) => {
    const started = await cli(repo, '--detach', '--port', '0', ...args);
    assert.equal(started.code, 0, started.stderr);
    return started;
  };
  try {
    const first = await round();
    assert.doesNotMatch(first.stderr, /last review/);
    await reviewAt(first.stdout.trim());
    assert.match((await cli(repo, 'wait')).stdout, /Thread `t1`[^]*## Next round[^]*--reply t1="<answer>"/);

    // The commented line moved down by one, and nobody answered.
    await writeFile(path.join(repo, 'a.txt'), 'zero\none\nTWO\nthree\n');
    assert.match((await round()).stderr, /1 open thread from the last review, not answered yet: t1\. Answer with --reply\./);

    await writeFile(answers, JSON.stringify([{ thread: 't1', body: 'It is a title.' }, { thread: 'gone', body: 'Lost.' }]));
    const second = await round('--notes', answers);
    assert.match(second.stderr, /1 open thread from the last review, all answered\./);
    assert.match(second.stderr, /note #2: no open thread gone, shown as a general note/);
    const { draft } = await reviewAt(second.stdout.trim());
    const [thread, lost] = draft.threads;
    assert.deepEqual(thread.end, { side: 'new', line: 3 }, 'the thread follows its line');
    assert.deepEqual(thread.comments.map((c) => [c.author, c.body, c.sent]), [['you', 'Why capitals?', true], ['agent', 'It is a title.', undefined]]);
    assert.deepEqual([lost.path, lost.comments[0].body], [null, 'Lost.']);
    assert.match((await cli(repo, 'wait')).stdout, /still open from an earlier review[^]*\*\*Reviewer:\*\* Why capitals\?\n- \*\*Agent \(new\):\*\* It is a title\./);
  } finally {
    await cli(repo, 'stop');
  }
});

test('threads can be answered without a file, next to notes from one', async () => {
  const repo = await makeRepo('replies');
  const detach = (...args) => cli(repo, '--detach', '--port', '0', ...args);
  try {
    const second = { id: 'u2', path: null, start: null, end: null, comments: [{ id: 'c2', author: 'you', body: 'Add a test.', at: 1 }] };
    const first = { id: 't1', path: null, start: null, end: null, comments: [{ id: 'c1', author: 'you', body: 'Why?', at: 1 }] };
    await reviewAt((await detach()).stdout.trim(), { threads: [first, second] });
    const notes = path.join(tmp, 'question.json');
    await writeFile(notes, JSON.stringify([{ body: 'Is this fine?' }]));
    const run = await detach('--notes', notes, '--reply', 't1=Because a = b.\nReally.', '--reply', 'u2 = Added.', '--reply', 'zz=Hm.');
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /2 open threads from the last review, all answered/);
    assert.match(run.stderr, /no open thread zz, shown as a general note/);
    const { draft } = await reviewAt(run.stdout.trim(), { threads: [] });
    const said = (id) => draft.threads.find((t) => t.id === id).comments.map((c) => `${c.author}: ${c.body}`);
    assert.deepEqual(said('t1'), ['you: Why?', 'agent: Because a = b.\nReally.']);
    assert.deepEqual(said('u2'), ['you: Add a test.', 'agent: Added.']);
    assert.ok(draft.threads.some((t) => t.comments[0].body === 'Is this fine?'));
  } finally {
    await cli(repo, 'stop');
  }
});

test('stop ends a session, and a new session replaces the one before', async () => {
  const repo = await makeRepo('stop');
  const ping = (link) => fetch(`${new URL(link).origin}/api/ping`).then((r) => r.json(), () => null);
  try {
    const first = (await cli(repo, '--detach', '--port', '0')).stdout.trim();
    const replacing = await cli(repo, '--detach', '--port', '0');
    const second = replacing.stdout.trim();
    assert.equal(await ping(first), null, 'the earlier session is gone');
    assert.match(replacing.stderr, /this replaces the review that was open\. Its link no longer works\./);
    assert.equal((await ping(second)).app, 'difficode');
    assert.equal((await cli(repo, 'stop')).code, 0);
    assert.equal(await ping(second), null);
    const fresh = await cli(repo, '--detach', '--port', '0');
    assert.doesNotMatch(fresh.stderr, /replaces/, 'nothing was open any more');
    assert.equal((await cli(repo, 'stop')).code, 0);
    assert.equal((await cli(repo, 'wait')).code, 4);
  } finally {
    await cli(repo, 'stop');
  }
});

test('clean waits for an open review, keeps open threads, and otherwise deletes everything difficode stored', async () => {
  const repo = await makeRepo('clean-up');
  const stored = path.join(repo, '.git', 'difficode');
  const detach = async () => (await cli(repo, '--detach', '--port', '0')).stdout.trim();
  try {
    const link = await detach();
    const refused = await cli(repo, 'clean');
    assert.equal(refused.code, 3);
    assert.ok(refused.stderr.includes(link), refused.stderr);
    await reviewAt(link);
    assert.ok((await readdir(stored)).includes('seen'));

    const partly = await cli(path.join(repo, 'sub'), 'clean');
    assert.equal(partly.code, 0);
    assert.match(partly.stderr, /deleted the stored review[^]*kept draft\.json/);
    assert.deepEqual(await readdir(stored), ['draft.json'], 'no copy of the code is left');
    assert.equal((await cli(repo, 'wait')).code, 4);
    const twice = await cli(repo, 'clean');
    assert.match(twice.stderr, /kept draft\.json/);
    assert.doesNotMatch(twice.stderr, /nothing to delete/);

    const data = await reviewAt(await detach(), { verdict: 'approve', summary: '', threads: [] });
    assert.deepEqual(data.draft.threads.map((t) => t.id), ['t1'], 'the open thread came back');
    assert.match((await cli(repo, 'wait')).stdout, /run `difficode clean`/);
    assert.equal((await cli(repo, 'clean')).code, 0);
    await assert.rejects(access(stored), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(repo, 'a.txt'), 'utf8'), 'one\nTWO\nthree\n', 'the change itself is untouched');

    const again = await cli(repo, 'clean');
    assert.deepEqual([again.code, again.stdout], [0, '']);
    assert.match(again.stderr, /nothing to delete/);
  } finally {
    await cli(repo, 'stop');
  }
  assert.equal((await cli(tmp, 'clean')).code, 2, 'outside a repository');
});

test('clean closes the open threads of an approval, and keeps those of a later review that asks for changes', async () => {
  const repo = await makeRepo('clean-approved');
  const stored = path.join(repo, '.git', 'difficode');
  const detach = async () => (await cli(repo, '--detach', '--port', '0')).stdout.trim();
  const ids = (data) => data.draft.threads.map((t) => t.id);
  try {
    await reviewAt(await detach(), { verdict: 'approve' });
    // Before the commit the thread comes back, and another verdict makes it count again.
    const data = await reviewAt(await detach(), {});
    assert.deepEqual(ids(data), ['t1']);
    const kept = await cli(repo, 'clean');
    assert.match(kept.stderr, /kept draft\.json/);
    assert.doesNotMatch(kept.stderr, /closed/);

    await reviewAt(await detach(), { verdict: 'approve' });
    // Threads of another branch without an approval are in the same file, and stay there.
    const file = path.join(stored, 'draft.json');
    const draft = JSON.parse(await readFile(file, 'utf8'));
    const waiting = draft.threads.map((t) => ({ ...t, id: 'other', comments: t.comments.map(({ approved, ...c }) => c) }));
    await writeFile(file, JSON.stringify({ ...draft, parked: { other: waiting } }));
    const partly = await cli(repo, 'clean');
    assert.match(partly.stderr, /closed 1 open thread of an approved review\.[^]*kept draft\.json/);
    assert.deepEqual(await readdir(stored), ['draft.json']);
    const left = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual([left.threads, left.parked], [[], { other: waiting }]);

    assert.deepEqual(ids(await reviewAt(await detach(), { verdict: 'approve' })), [], 'the approved thread does not come back');
    await rm(file);
    await reviewAt(await detach(), { verdict: 'approve' });
    const all = await cli(repo, 'clean');
    assert.match(all.stderr, /closed 1 open thread/);
    assert.doesNotMatch(all.stderr, /kept/);
    await assert.rejects(access(stored), { code: 'ENOENT' });
  } finally {
    await cli(repo, 'stop');
  }
});

test('agent input that cannot be used is refused with the reason', async () => {
  const repo = await makeRepo('bad-input');
  const input = async (name, text) => {
    await writeFile(path.join(tmp, name), text);
    return `../${name}`;
  };
  const cases = [
    [['--summary', '@../missing.md'], /--summary: cannot read \.\.\/missing\.md/],
    [['--reply', 'done'], /--reply must be a thread id and an answer, as in --reply t1="Done\.", got "done"/],
    [['--reply', 't1='], /--reply must be/],
    [['--notes', '../missing.json'], /--notes: cannot read .* as JSON/],
    [['--notes', await input('half.json', '[{ "path":')], /--notes: cannot read .* as JSON/],
    [['--notes', await input('object.json', '{}')], /--notes: /],
    [['--context=-1'], /--context must be a number/],
    [['wait', '--format', 'xml'], /--format must be md or json/],
    [['wait', '--timeout', 'soon'], /--timeout must be a number/],
  ];
  for (const [args, message] of cases) {
    const run = await cli(repo, ...args);
    assert.equal(run.code, 2, args.join(' '));
    assert.match(run.stderr, message);
    assert.equal(run.stdout, '');
  }
});

test('a note that fits no line is reported, and the review still starts', async () => {
  const repo = await makeRepo('stray-note');
  await writeFile(path.join(tmp, 'stray.json'), JSON.stringify([{ path: 'gone.txt', line: 1, body: 'Where?' }]));
  const run = start(repo, '--port', '0', '--notes', '../stray.json');
  await reviewAt(await linkFrom(run));
  const { code, stderr } = await run.done;
  assert.equal(code, 0);
  assert.match(stderr, /note .*gone\.txt/);
});

test('wait can print a sent review again, in either format, and says when its file is gone', async () => {
  const repo = await makeRepo('again');
  await reviewAt((await cli(repo, '--detach', '--port', '0')).stdout.trim());
  assert.match((await cli(repo, 'wait')).stdout, /^# Code review: changes requested\n/);
  assert.equal(JSON.parse((await cli(repo, 'wait', '--format', 'json')).stdout).verdict, 'changes');
  await rm(path.join(repo, '.git', 'difficode', 'review.md'));
  const gone = await cli(repo, 'wait');
  assert.equal(gone.code, 4);
  assert.match(gone.stderr, /review\.md is missing/);
});

test('a session whose process died counts as ended', async () => {
  const repo = await makeRepo('died');
  const dead = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => dead.on('close', resolve));
  await mkdir(path.join(repo, '.git', 'difficode'), { recursive: true });
  await writeFile(path.join(repo, '.git', 'difficode', 'session.json'), JSON.stringify({ id: 'x', pid: dead.pid, port: 1, url: 'http://127.0.0.1:1/open/x', state: 'open' }));
  const waited = await cli(repo, 'wait');
  assert.equal(waited.code, 4);
  assert.match(waited.stderr, /ended without a review/);
  assert.equal((await cli(repo, 'stop')).code, 4);
});

test('a session whose pid belongs to another program now counts as ended', async () => {
  const repo = await makeRepo('restarted');
  const dir = path.join(repo, '.git', 'difficode');
  await mkdir(dir, { recursive: true });
  // This test is that other program: it is alive, and it is no session.
  await writeFile(path.join(dir, 'session.json'), JSON.stringify({ id: 'x', pid: process.pid, port: 1, url: 'http://127.0.0.1:1/open/x', state: 'open' }));
  assert.equal((await cli(repo, 'wait', '--timeout', '1')).code, 4);
  assert.equal((await cli(repo, 'stop')).code, 4);
  assert.equal((await cli(repo, 'clean')).code, 0);
});

/** Stores a session that belongs to this test, and answers its ping with `onPing`. */
async function fakeSession(t, name, onPing) {
  const repo = await makeRepo(name);
  const dir = path.join(repo, '.git', 'difficode');
  await mkdir(path.join(dir, 'seen'), { recursive: true });
  const server = http.createServer((req, res) => onPing(res, dir, session, req));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  const session = { id: 'x', pid: process.pid, port, url: `http://127.0.0.1:${port}/open/x`, state: 'open' };
  await writeFile(path.join(dir, 'session.json'), JSON.stringify(session));
  await writeFile(path.join(dir, 'draft.json'), '{}');
  return { repo, dir, url: session.url };
}

test('a session that is too busy to answer is left alone', async (t) => {
  const { repo, dir, url } = await fakeSession(t, 'busy', () => {});
  const stored = (await readdir(dir)).sort();
  const cleaned = await cli(repo, 'clean');
  assert.equal(cleaned.code, 3);
  assert.ok(cleaned.stderr.includes(url), cleaned.stderr);
  assert.deepEqual((await readdir(dir)).sort(), stored, 'nothing is deleted');

  const waited = await cli(repo, 'wait', '--timeout', '0');
  assert.equal(waited.code, 3, 'it may still send its review');
  // This test is the process of that session, so it would not get here if it had been stopped.
  const stopped = await cli(repo, 'stop');
  assert.equal(stopped.code, 3);
  assert.match(stopped.stderr, /it does not answer/);
});

/** Runs the command as a sandbox would: `code` is JavaScript that replaces what the sandbox forbids. */
async function sandboxed(repo, code, ...args) {
  const file = path.join(tmp, `sandbox-${args[0]}-${path.basename(repo)}.mjs`);
  await writeFile(file, `const deny = (what) => Object.assign(new Error(what + ' EPERM'), { code: 'EPERM' });\n${code}`);
  return startWith({ ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(file)}` }, repo, ...args).done;
}
const NO_PORT = `import net from 'node:net';
net.Server.prototype.listen = function () { process.nextTick(() => this.emit('error', deny('listen'))); return this; };`;
const NO_WRITE = `import { promises } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ['appendFile', 'writeFile', 'rm']) promises[name] = async () => { throw deny(name); };
syncBuiltinESMExports();`;
const NO_CONNECTION = `import net from 'node:net';
net.Socket.prototype.connect = function () { process.nextTick(() => this.destroy(deny('connect'))); return this; };`;

test('in a sandbox that keeps wait from asking, an open review is neither over nor deleted', async (t) => {
  const { repo, dir } = await fakeSession(t, 'sandbox-open', () => {});
  const stored = (await readdir(dir)).sort();
  assert.equal((await sandboxed(repo, NO_CONNECTION, 'wait', '--timeout', '0')).code, 3);
  assert.equal((await sandboxed(repo, NO_CONNECTION, 'clean')).code, 3);
  assert.deepEqual((await readdir(dir)).sort(), stored);
});

test('what a sandbox forbids is said in plain words, with where to read on', async () => {
  const repo = await makeRepo('sandbox-denied');
  const guide = /allow `difficode` to run outside of it: https:.*agents\.md#sandboxes/;
  const cases = [
    [NO_WRITE, ['--detach'], 70, /not allowed to write to .*difficode \(EPERM\)/],
    [NO_PORT, ['--port', '0'], 70, /not allowed to open a port on 127\.0\.0\.1 \(EPERM\)/],
    [NO_WRITE, ['clean'], 70, /not allowed to delete files in .*difficode \(EPERM\)/],
  ];
  for (const [code, args, exit, reason] of cases) {
    const failed = await sandboxed(repo, code, ...args);
    assert.equal(failed.code, exit, args[0]);
    assert.match(failed.stderr, reason);
    assert.match(failed.stderr, guide);
    assert.doesNotMatch(failed.stderr, /unexpected|\n\s+at /);
  }
});

test('--detach passes on why its background session did not start', async () => {
  const repo = await makeRepo('sandbox-background');
  const failed = await sandboxed(repo, NO_PORT, '--detach');
  assert.equal(failed.code, 4);
  assert.match(failed.stderr, /not allowed to open a port[^]*did not start/);
});

test('after a failed start, wait does not take the review before it for a new one', async () => {
  for (const args of [['--detach'], []]) {
    const repo = await makeRepo(`old-review-${args.length}`);
    await reviewAt((await cli(repo, '--detach', '--port', '0')).stdout.trim());
    const read = await cli(repo, 'wait');
    assert.equal(read.code, 0);
    assert.match(read.stderr, /this review was sent (less than a minute|1 minute) ago/);
    assert.equal((await sandboxed(repo, NO_PORT, ...args)).code, args.length ? 4 : 70);
    const waited = await cli(repo, 'wait');
    assert.deepEqual([waited.code, waited.stdout], [4, '']);
    assert.match(waited.stderr, /last start failed, so there is no new review/);
    assert.ok(waited.stderr.includes(stored(repo, 'review.md')), 'the review before it can still be found');
    const again = await cli(repo, '--detach', '--port', '0');
    assert.equal((await cli(repo, 'wait', '--timeout', '0')).code, 3, again.stderr);
    await cli(repo, 'stop');
  }
});

test('a removed worktree does not come back because its review was still open', async (t) => {
  const repo = await makeRepo('has-worktree');
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const tree = path.join(tmp, 'worktree');
  git('worktree', 'add', '-q', tree);
  await writeFile(path.join(tree, 'a.txt'), 'one\nTWO\nthree\n');
  const run = start(tree, '--port', '0');
  t.after(() => run.child.kill());
  const link = await linkFrom(run);
  const opened = await fetch(link, { redirect: 'manual' });
  const headers = { Cookie: opened.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
  const { origin } = new URL(link);
  await (await fetch(`${origin}/api/review`, { headers })).text();
  const kept = path.join(repo, '.git', 'worktrees');
  await rm(kept, { recursive: true, force: true, maxRetries: 10 }); // what `git worktree remove` does to it
  const saved = await fetch(`${origin}/api/draft`, { method: 'PUT', headers, body: JSON.stringify({ verdict: null, summary: 'Late.', viewed: [], threads: [] }) });
  assert.equal(saved.status, 410);
  assert.match((await saved.json()).error, /was removed/);
  const { port } = new URL(link);
  const ended = await fetch(`http://127.0.0.1:${port}/api/stop`, { method: 'POST', headers: { 'X-Difficode-Token': link.split('/').at(-1) } });
  assert.equal(ended.status, 200);
  assert.equal((await run.done).code, 4);
  assert.doesNotMatch(run.stderr, /unexpected/);
  await assert.rejects(access(kept), 'nothing of it is there again');
});

test('stop asks the session to end, and does not end its process from outside', async (t) => {
  const asked = [];
  const { repo, dir } = await fakeSession(t, 'asks', (res, store, session, req) => {
    asked.push(`${req.method} ${req.url} ${req.headers['x-difficode-token'] ?? ''}`.trim());
    if (req.url === '/api/stop') writeFileSync(path.join(store, 'session.json'), JSON.stringify({ ...session, state: 'sent' }));
    res.end(JSON.stringify({ app: 'difficode', id: 'x' }));
  });
  const signals = [];
  const onSignal = (signal) => signals.push(signal);
  process.on('SIGTERM', onSignal);
  t.after(() => process.off('SIGTERM', onSignal));
  const run = await cli(repo, 'stop');
  assert.equal(run.code, 0);
  assert.match(run.stderr, /already on its way and has been sent/);
  assert.deepEqual(asked, ['GET /api/ping', 'POST /api/stop x']);
  assert.deepEqual(signals, []);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'session.json'), 'utf8')).state, 'sent');
});

test('without uncommitted changes, the last commit is offered when there is one before it', async () => {
  const repo = await makeRepo('committed', { changed: false });
  assert.doesNotMatch((await cli(repo)).stderr, /HEAD~1/, 'the first commit has nothing to compare with');
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'second'], { cwd: repo });
  const run = await cli(repo);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /to look at the last commit, run `difficode HEAD~1`/);
  assert.match((await cli(repo, '--detach')).stderr, /run `difficode HEAD~1 --detach`/, 'an agent must not end up waiting in the foreground');
  assert.doesNotMatch((await cli(repo, '--staged')).stderr, /HEAD~1/);
});

test('another program on the port of an old session is not taken for it', async (t) => {
  for (const [name, answer] of [['other-session', '{"app":"difficode","id":"y"}'], ['other-app', '<p>Hello</p>']]) {
    const { repo } = await fakeSession(t, name, (res) => res.end(answer));
    assert.equal((await cli(repo, 'wait', '--timeout', '1')).code, 4, name);
    assert.equal((await cli(repo, 'stop')).code, 4, name);
    assert.equal((await cli(repo, 'clean')).code, 0, name);
  }
});

test('a review sent just when wait looks for its session is still printed', async (t) => {
  const { repo } = await fakeSession(t, 'just-sent', async (res, dir, session) => {
    await writeFile(path.join(dir, 'review.md'), '# Code review: approved\n');
    await writeFile(path.join(dir, 'session.json'), JSON.stringify({ ...session, state: 'sent' }));
    res.destroy();
  });
  const waited = await cli(repo, 'wait');
  assert.deepEqual([waited.code, waited.stdout], [0, '# Code review: approved\n']);
});

test('an error nobody expected has its own exit code and its details', async () => {
  const repo = await makeRepo('unexpected');
  await writeFile(path.join(repo, '.git', 'difficode'), 'a file where the directory belongs');
  const failed = await cli(repo, '--detach');
  assert.equal(failed.code, 70);
  assert.match(failed.stderr, /^difficode: unexpected error: .*EEXIST/);
});

test('a port the system refuses, or one that is no whole number, does not stop the review', async () => {
  const repo = await makeRepo('ports');
  for (const port of ['1', '6000', '7433.4']) {
    const run = start(repo, '--port', port);
    assert.notEqual(new URL(await linkFrom(run)).port, '6000', 'no browser opens this one');
    run.child.kill();
    await run.done;
  }
});

test('--open hands the link to the system, and a missing opener is only a note', { skip: process.platform === 'win32' }, async () => {
  const repo = await makeRepo('open');
  const bin = path.join(tmp, 'bin');
  const opened = path.join(tmp, 'opened.txt');
  await mkdir(bin);
  const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const script = async (name, body) => {
    await writeFile(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    await chmod(path.join(bin, name), 0o755);
  };
  await script('git', `exec "${git}" "$@"`);
  const env = { ...process.env, PATH: bin };

  const without = startWith(env, repo, '--open', '--port', '0');
  await reviewAt(await linkFrom(without));
  const plain = await without.done;
  assert.equal(plain.code, 0);
  assert.match(plain.stderr, /could not open the browser .* Open the link yourself/);

  await script(process.platform === 'darwin' ? 'open' : 'xdg-open', `printf %s "$1" > "${opened}"`);
  const run = startWith(env, repo, '--open', '--port', '0');
  const link = await linkFrom(run);
  let seen = '';
  for (let i = 0; i < 100 && seen !== link; i++) {
    seen = await readFile(opened, 'utf8').catch(() => '');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(seen, link);
  await reviewAt(link);
  assert.equal((await run.done).code, 0);
});

const stored = (repo, name) => path.join(repo, '.git', 'difficode', name);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('two starts at the same time leave one review, and wait finds it', async () => {
  const repo = await makeRepo('parallel');
  const waiting = [];
  try {
    await cli(repo, '--detach', '--port', '0');
    waiting.push(start(repo, 'wait', '--timeout', '60'));
    await pause(300);
    const runs = await Promise.all([1, 2, 3].map(() => cli(repo, '--detach', '--port', '0')));
    const links = runs.filter((run) => run.code === 0).map((run) => run.stdout.trim());
    const { url } = JSON.parse(await readFile(stored(repo, 'session.json'), 'utf8'));
    assert.ok(links.includes(url), JSON.stringify(runs));
    for (const run of runs) if (run.code !== 0) assert.match(run.stderr, /another review was started here at the same time/);
    for (const link of links) {
      const answers = await fetch(`${new URL(link).origin}/api/ping`).then(() => true, () => false);
      assert.equal(answers, link === url, 'only the last one is still there');
    }
    assert.equal(waiting[0].child.exitCode, null, 'wait goes on with the new session');
    await reviewAt(url);
    assert.match((await waiting[0].done).stdout, /Why capitals\?/);
  } finally {
    waiting[0]?.child.kill();
    await cli(repo, 'stop');
  }
});

test('a lock that a crash left behind does not stop the next start', async () => {
  const repo = await makeRepo('lock');
  const dead = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => dead.on('close', resolve));
  await mkdir(stored(repo, ''), { recursive: true });
  await writeFile(stored(repo, 'start.lock'), String(dead.pid));
  try {
    assert.equal((await cli(repo, '--detach', '--port', '0')).code, 0);
    await assert.rejects(access(stored(repo, 'start.lock')), { code: 'ENOENT' });
  } finally {
    await cli(repo, 'stop');
  }
});

test('comments that cannot be read are kept, and never taken for none', async () => {
  const repo = await makeRepo('damaged');
  await mkdir(stored(repo, ''), { recursive: true });
  await writeFile(stored(repo, 'draft.json'), '{"threads": [{"id": "t1", "comm');
  try {
    const run = await cli(repo, '--detach', '--port', '0');
    assert.equal(run.code, 0);
    assert.match(run.stderr, /the stored comments are damaged and could not be read\. The file is kept as .*draft-unreadable-\d+\.json/);
    await cli(repo, 'stop');
    const cleaned = await cli(repo, 'clean');
    assert.match(cleaned.stderr, /kept draft-unreadable-\d+\.json in /);
    const [name, ...others] = await readdir(stored(repo, ''));
    assert.deepEqual(others, []);
    assert.equal(await readFile(stored(repo, name), 'utf8'), '{"threads": [{"id": "t1", "comm');
  } finally {
    await cli(repo, 'stop');
  }
});

test('comments the system does not let it read stop the start', { skip: process.platform === 'win32' || process.getuid() === 0 }, async () => {
  const repo = await makeRepo('unreadable');
  await mkdir(stored(repo, ''), { recursive: true });
  await writeFile(stored(repo, 'draft.json'), '{"threads": []}');
  await chmod(stored(repo, 'draft.json'), 0o000);
  for (const command of ['--detach', 'clean']) {
    const run = await cli(repo, command);
    assert.equal(run.code, 70);
    assert.match(run.stderr, /not allowed to read .*draft\.json \(EACCES\)/);
  }
  await access(stored(repo, 'draft.json'));
});

test('a folder that can only be read leaves no server behind', { skip: process.platform === 'win32' || process.getuid() === 0 }, async () => {
  const repo = await makeRepo('read-only');
  await mkdir(stored(repo, ''), { recursive: true });
  await writeFile(stored(repo, 'server.log'), '');
  await chmod(stored(repo, ''), 0o555);
  try {
    for (const args of [['--detach'], []]) {
      const run = await cli(repo, ...args);
      assert.equal(run.code, 70);
      assert.match(run.stderr, /not allowed to write to .*difficode \(EACCES\)/);
    }
  } finally {
    await chmod(stored(repo, ''), 0o755);
  }
});

test('a session that cannot be stored ends, instead of running where nobody finds it', async () => {
  const repo = await makeRepo('unstored');
  await mkdir(path.join(stored(repo, 'session.json'), 'in the way'), { recursive: true });
  const run = await cli(repo, '--port', '0');
  assert.equal(run.code, 70);
  assert.match(run.stderr, /unexpected error/);
});

test('a proxy for other addresses does not hide an open review', async () => {
  const repo = await makeRepo('proxy');
  const env = { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9' };
  delete env.NO_PROXY;
  delete env.no_proxy;
  try {
    await cli(repo, '--detach', '--port', '0');
    assert.equal((await startWith(env, repo, 'wait', '--timeout', '0').done).code, 3);
    assert.equal((await startWith(env, repo, 'clean').done).code, 3);
    assert.equal((await startWith(env, repo, 'stop').done).code, 0);
  } finally {
    await cli(repo, 'stop');
  }
});

test('a comment that was not sent keeps its line over several starts, also when one of them is about something else', async () => {
  const repo = await makeRepo('starts');
  const code = 'function a() {\n  return null;\n}\nfunction b() {\n  return null;\n}\n';
  const edit = (top) => writeFile(path.join(repo, 'a.txt'), top + code);
  const open = async (...args) => {
    const { origin, href } = new URL((await cli(repo, '--detach', '--port', '0', ...args)).stdout.trim());
    const headers = { Cookie: (await fetch(href, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
    return { origin, headers, review: await (await fetch(`${origin}/api/review`, { headers })).json() };
  };
  const line = { side: 'new', line: 5 };
  const comment = { id: 't1', path: 'a.txt', start: line, end: line, quote: [{ t: 'add', s: '  return null;' }], comments: [{ id: 'c1', author: 'you', body: 'Why?', at: 1 }] };
  try {
    await edit('');
    const { origin, headers } = await open();
    const saved = await fetch(`${origin}/api/draft`, { method: 'PUT', headers, body: JSON.stringify({ verdict: null, summary: '', viewed: [], threads: [comment] }) });
    assert.equal(saved.status, 200);
    await writeFile(path.join(repo, 'b.txt'), 'other\n');
    execFileSync('git', ['add', 'b.txt'], { cwd: repo });
    assert.equal((await cli(repo, '--detach', '--port', '0', '--staged')).code, 0);
    assert.deepEqual((await open()).review.draft.threads[0].end, line, 'the staged change has no place for it');
    for (const top of ['// one\n', '// one\n// two\n']) {
      await edit(top);
      assert.equal((await cli(repo, '--detach', '--port', '0', '--summary', 'Again.')).code, 0);
    }
    const { review } = await open();
    assert.deepEqual(review.draft.threads.map((t) => t.end.line), [7]);
  } finally {
    await cli(repo, 'stop');
  }
});

test('text from a pipe reaches the background session', async () => {
  const repo = await makeRepo('pipe');
  try {
    const child = spawn(process.execPath, [BIN, '--detach', '--port', '0', '--summary', '@/dev/stdin'], { cwd: repo, stdio: ['pipe', 'pipe', 'inherit'] });
    let link = '';
    child.stdout.setEncoding('utf8').on('data', (s) => (link += s));
    child.stdin.end('\uFEFFSaid through a pipe.');
    assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
    assert.equal((await reviewAt(link.trim())).agentSummary, 'Said through a pipe.');
    assert.deepEqual((await readdir(stored(repo, ''))).filter((name) => name.startsWith('agent-')), [], 'nothing is left of it');
  } finally {
    await cli(repo, 'stop');
  }
});

test('stop lets a review in the foreground end by itself, as one without a review', async () => {
  const repo = await makeRepo('ended');
  const run = start(repo, '--port', '0');
  await linkFrom(run);
  assert.equal((await cli(repo, 'stop')).code, 0);
  const { code, stderr } = await run.done;
  assert.equal(code, 4);
  assert.match(stderr, /session ended without a review/);
});

test('Ctrl+C ends a review as cancelled', { skip: process.platform === 'win32' }, async () => {
  const repo = await makeRepo('cancelled');
  const cancelled = start(repo, '--port', '0');
  await linkFrom(cancelled);
  cancelled.child.kill('SIGINT');
  assert.equal((await cancelled.done).code, 130);
});

test('a reader that stops early, an option after --, and an empty value', { skip: process.platform === 'win32' }, async () => {
  const repo = await makeRepo('edges');
  try {
    const run = await cli(repo, '--detach', '--port', '0', '--', 'HEAD');
    assert.equal(run.code, 0, run.stderr);
    await reviewAt(run.stdout.trim());
    await cli(repo, 'wait');
    await writeFile(stored(repo, 'review.md'), 'line\n'.repeat(200_000));
    const child = spawn(process.execPath, [BIN, 'wait'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (s) => (stderr += s));
    child.stdout.once('data', () => child.stdout.destroy());
    assert.deepEqual([await new Promise((resolve) => child.on('close', resolve)), stderr], [0, 'difficode: this review was sent less than a minute ago.\n']);
  } finally {
    await cli(repo, 'stop');
  }
  for (const option of ['--timeout', '--undo', '--context', '--port']) {
    const refused = option === '--timeout' ? await cli(repo, 'wait', option, '') : await cli(repo, option, '');
    assert.equal(refused.code, 2, option);
  }
});

test('every name a system has for a reader that is gone counts as one, and a full disk does not', async () => {
  const repo = await makeRepo('gone');
  const failing = (code) => `process.stdout._write = (chunk, encoding, done) => done(Object.assign(new Error('write ${code}'), { code: '${code}' }));`;
  for (const code of ['EPIPE', 'ENOTCONN', 'ECONNRESET', 'EOF']) {
    const run = await sandboxed(repo, failing(code), '--version');
    assert.deepEqual([run.code, run.stderr], [0, ''], code);
  }
  const full = await sandboxed(repo, failing('ENOSPC'), '--version');
  assert.notEqual(full.code, 0);
  assert.match(full.stderr, /ENOSPC/);
});

test('open threads come along to a new branch, and wait for theirs when other work is reviewed', async () => {
  const repo = await makeRepo('branch');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'pipe' });
  git('branch', 'other');
  const detach = async () => {
    const run = await cli(repo, '--detach', '--port', '0');
    assert.equal(run.code, 0, run.stderr);
    return { ...run, link: run.stdout.trim() };
  };
  const general = { id: 'g1', path: null, start: null, end: null, comments: [{ id: 'c9', author: 'you', body: 'Add tests.', at: 1 }] };
  try {
    await reviewAt((await detach()).link, { threads: [general] });
    await cli(repo, 'wait');
    git('checkout', '-q', '-b', 'feature');
    const next = await detach();
    assert.match(next.stderr, /1 open thread from the last review, not answered yet: g1/);
    await reviewAt(next.link, { threads: [general] });
    await cli(repo, 'wait');
    git('commit', '-qam', 'the change');
    git('switch', '-q', 'other');
    await writeFile(path.join(repo, 'a.txt'), 'other work\n');
    assert.match((await detach()).stderr, /1 open thread from feature will come back when that branch is reviewed again/);
  } finally {
    await cli(repo, 'stop');
  }
});

test('a note behind the end of its file is shown on the whole file', async () => {
  const repo = await makeRepo('behind');
  const notes = path.join(tmp, 'behind.json');
  await writeFile(notes, `\uFEFF${JSON.stringify([{ path: 'a.txt', line: 9999, body: 'Where?' }])}`);
  try {
    const run = await cli(repo, '--detach', '--port', '0', '--notes', notes, '--summary', 'x'.repeat(20_001));
    assert.match(run.stderr, /a note on a\.txt is for line 9999, but the file has 3/);
    assert.match(run.stderr, /--summary is longer than 20,000 characters/);
    const { draft } = await reviewAt(run.stdout.trim());
    assert.deepEqual([draft.threads[0].path, draft.threads[0].end], ['a.txt', null]);
  } finally {
    await cli(repo, 'stop');
  }
});
