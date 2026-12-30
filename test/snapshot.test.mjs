import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { collect } from '../src/git.mjs';
import { changesSince, earlierLines, keepSnapshot, takeSnapshot } from '../src/snapshot.mjs';

let tmp;
let repo;
let dir;
const put = (name, content) => writeFile(path.join(repo, name), content);
const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
const lines = (n, change = {}) => Array.from({ length: n }, (_, i) => `${change[i + 1] ?? `line ${i + 1}`}\n`).join('');

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-snapshot-'));
  repo = path.join(tmp, 'repo');
  await mkdir(repo);
  git('init', '-q', '-b', 'main');
  for (const name of ['edited.txt', 'same.txt', 'back.txt', 'gone.txt', 'run me.txt']) await put(name, lines(30));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  dir = path.join(repo, '.git', 'difficode');
});
after(() => rm(tmp, { recursive: true, force: true, maxRetries: 10 }));

const session = async () => {
  const { model, readNewSide } = await collect(repo);
  await takeSnapshot(dir, model, readNewSide);
  return { model, readNewSide, since: await changesSince(dir, model) };
};

test('the next round knows what changed since the review was sent', async () => {
  await put('edited.txt', lines(30, { 5: 'first try' }));
  await put('same.txt', lines(30, { 5: 'fine' }));
  await put('back.txt', lines(30, { 5: 'not needed' }));
  await put('run me.txt', lines(30, { 5: 'fine' }));
  await put('logo.bin', Buffer.from([0, 1, 2]));
  await put('icon.bin', Buffer.from([0, 1, 2]));
  await rm(path.join(repo, 'gone.txt'));
  assert.equal((await session()).since, null, 'there was no review yet');
  assert.equal((await session()).since, null, 'a session that sent nothing is not one either');
  await keepSnapshot(dir);

  await put('edited.txt', lines(30, { 5: 'second try', 25: 'and more' }));
  await put('back.txt', lines(30));
  await put('icon.bin', Buffer.from([0, 1, 3]));
  await put('new.txt', 'hello\n');
  const { since, model } = await session();
  assert.deepEqual(since.gone, ['back.txt']);
  const { 'edited.txt': edited, ...others } = since.files;
  assert.deepEqual(others, { 'gone.txt': 'same', 'icon.bin': 'whole', 'logo.bin': 'same', 'new.txt': 'whole', 'run me.txt': 'same', 'same.txt': 'same' });
  assert.deepEqual([edited.additions, edited.deletions, edited.hunks.length], [2, 2, 2]);
  assert.deepEqual(
    edited.hunks[0].rows.filter((r) => r.t !== 'ctx'),
    [{ t: 'del', o: 5, s: 'first try' }, { t: 'add', n: 5, s: 'second try' }],
    'the earlier try is what it is compared with, not the commit',
  );

  assert.equal(await changesSince(dir, { ...model, branch: 'other' }), null, 'another branch had no review');
  assert.equal(await changesSince(dir, { ...model, files: [{ path: 'elsewhere.txt' }] }), null, 'nothing in common with the last review');
});

test('a file written again while it is copied is shown whole, and no name leads out of the folder', async () => {
  const model = { branch: 'main', files: [{ path: '../../escape.txt', status: 'added', hunks: [{ rows: [{ t: 'add', n: 1, s: 'old' }] }] }] };
  await takeSnapshot(dir, model, async () => ['old']);
  assert.deepEqual((await readdir(path.join(dir, 'now'))).map((n) => (/^[0-9a-f]{40}$/.test(n) ? 'hash' : n)).sort(), ['files.json', 'hash']);
  await keepSnapshot(dir);
  await takeSnapshot(dir, model, async () => ['newer']);
  assert.deepEqual((await changesSince(dir, model)).files, { '../../escape.txt': 'whole' });
});

test('line endings that git converts do not count as changes', async () => {
  git('config', 'core.autocrlf', 'true');
  try {
    const crlf = (change) => lines(30, change).replaceAll('\n', '\r\n');
    await put('edited.txt', crlf({ 5: 'windows' }));
    await put('same.txt', crlf({ 5: 'fine' }));
    await session();
    await keepSnapshot(dir);
    await put('edited.txt', crlf({ 5: 'windows', 9: 'more' }));
    const { since } = await session();
    assert.equal(since.files['same.txt'], 'same');
    assert.deepEqual(since.files['edited.txt'].hunks[0].rows.filter((r) => r.t !== 'ctx').map((r) => r.s), ['line 9', 'more']);
  } finally {
    git('config', '--unset', 'core.autocrlf');
  }
});

test('a rebase that stopped halfway is noticed', async () => {
  const other = path.join(tmp, 'rebase');
  const run = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: other, stdio: 'pipe' });
  const commit = async (text) => {
    await writeFile(path.join(other, 'a.txt'), `${text}\n`);
    run('add', '-A');
    run('commit', '-q', '-m', text);
  };
  await mkdir(other);
  run('init', '-q', '-b', 'main');
  await commit('base');
  run('switch', '-q', '-c', 'feature');
  await commit('mine');
  run('switch', '-q', 'main');
  await commit('theirs');
  run('switch', '-q', 'feature');
  assert.equal((await collect(other, { target: 'main...HEAD' })).rebasing, false);
  assert.throws(() => run('rebase', 'main'));
  assert.equal((await collect(other, { target: 'main...HEAD' })).rebasing, true);
});

test('a change that reads the same is still a change', async () => {
  const latin = (byte) => Buffer.from([0x61, byte, 10]);
  await put('latin.txt', latin(0xa3));
  await put('last.txt', 'end\n');
  await symlink('last.txt', path.join(repo, 'link'));
  const first = await session();
  await keepSnapshot(dir);
  const hashOf = (p) => first.model.files.find((f) => f.path === p).hash;
  assert.deepEqual(await earlierLines(dir, 'last.txt', hashOf('last.txt')), ['end']);
  assert.equal(await earlierLines(dir, 'last.txt', 'another'), null, 'a copy of other code');
  assert.equal(await earlierLines(dir, 'link', hashOf('link')), null, 'not copied');
  const list = path.join(dir, 'seen', 'files.json');
  const current = await readFile(list, 'utf8');
  const { files, ...rest } = JSON.parse(current);
  for (const file of Object.values(files)) delete file.hash;
  await writeFile(list, JSON.stringify({ ...rest, files }));
  assert.deepEqual(await earlierLines(dir, 'last.txt', 'the hash of 0.6.1'), ['end'], 'after an update from a version that stored no hash');
  await writeFile(list, current);

  await put('latin.txt', latin(0xa5));
  await put('last.txt', 'end');
  const { since } = await session();
  assert.deepEqual([since.files['latin.txt'], since.files['last.txt'], since.files.link], ['whole', 'whole', 'same']);
});
