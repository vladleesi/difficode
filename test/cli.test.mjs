import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
  const child = spawn(process.execPath, [BIN, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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
async function reviewAt(link) {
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
  for (const word of ['difficode wait', 'difficode stop', '--staged', '--detach']) assert.ok(help.stdout.includes(word), word);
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
  assert.match(stdout, /### 1\. `a\.txt` line 2\n\n```diff\n\+TWO\n```\n\n- \*\*Reviewer:\*\* Why capitals\?/);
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
    assert.match(stdout, /1 agent note got no reply\./);
  } finally {
    await cli(repo, 'stop');
  }
});

test('stop ends a session, and a new session replaces the one before', async () => {
  const repo = await makeRepo('stop');
  const ping = (link) => fetch(`${new URL(link).origin}/api/ping`).then((r) => r.json(), () => null);
  try {
    const first = (await cli(repo, '--detach', '--port', '0')).stdout.trim();
    const second = (await cli(repo, '--detach', '--port', '0')).stdout.trim();
    assert.equal(await ping(first), null, 'the earlier session is gone');
    assert.equal((await ping(second)).app, 'difficode');
    assert.equal((await cli(repo, 'stop')).code, 0);
    assert.equal(await ping(second), null);
    assert.equal((await cli(repo, 'wait')).code, 4);
  } finally {
    await cli(repo, 'stop');
  }
});
