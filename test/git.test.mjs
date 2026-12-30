import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { GitError, collect, treeOrder } from '../src/git.mjs';

let repo;
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
const write = async (rel, text) => {
  await mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
  await writeFile(path.join(repo, rel), text);
};
const numbered = (count, change = {}) =>
  Array.from({ length: count }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

before(async () => {
  // git reports resolved paths, and the temporary directory is a symlink on macOS.
  repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'difficode-git-')));
  git('init', '-q', '-b', 'main');
  await write('src/keep.txt', numbered(30));
  await write('src/old name.txt', numbered(12));
  await write('gone.txt', 'bye\n');
  await write('.gitignore', 'ignored/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  await write('src/keep.txt', numbered(30, { 15: 'changed 15' }));
  await rename(path.join(repo, 'src/old name.txt'), path.join(repo, 'src/new name.txt'));
  await rm(path.join(repo, 'gone.txt'));
  await write('fresh/файл.txt', 'no newline at end');
  await write('fresh/blob.bin', Buffer.from([1, 0, 2, 0]));
  await write('ignored/secret.txt', 'not part of the review\n');
  await symlink('/etc/hosts', path.join(repo, 'fresh/link'));
  git('add', '-A', 'src');
});
after(() => rm(repo, { recursive: true, force: true, maxRetries: 10 }));

test('working tree against HEAD: every kind of change, untracked files included', async () => {
  const { model, readNewSide, gitDir } = await collect(path.join(repo, 'src'));
  assert.equal(gitDir, path.join(repo, '.git'));
  assert.deepEqual(model.compare, { from: 'HEAD', to: 'working tree' });
  const by = Object.fromEntries(model.files.map((f) => [f.path, f]));
  assert.deepEqual(Object.keys(by).sort(), ['fresh/blob.bin', 'fresh/link', 'fresh/файл.txt', 'gone.txt', 'src/keep.txt', 'src/new name.txt']);

  assert.deepEqual([by['src/keep.txt'].status, by['src/keep.txt'].additions, by['src/keep.txt'].deletions], ['modified', 1, 1]);
  assert.deepEqual([by['src/new name.txt'].status, by['src/new name.txt'].oldPath], ['renamed', 'src/old name.txt']);
  assert.equal(by['gone.txt'].status, 'deleted');
  assert.deepEqual([by['fresh/файл.txt'].status, by['fresh/файл.txt'].untracked], ['added', true]);
  assert.deepEqual(by['fresh/файл.txt'].hunks[0].rows, [{ t: 'add', n: 1, s: 'no newline at end', noEol: true }]);
  assert.equal(by['fresh/blob.bin'].binary, true);
  // Windows stores the target with its own separators.
  const target = process.platform === 'win32' ? await readlink(path.join(repo, 'fresh/link')) : '/etc/hosts';
  assert.deepEqual(by['fresh/link'].hunks[0].rows[0].s, target, 'a symlink shows its target, not the target file');
  assert.equal(model.additions, model.files.reduce((sum, f) => sum + f.additions, 0));

  const lines = await readNewSide('src/keep.txt');
  assert.deepEqual([lines.length, lines[14]], [30, 'changed 15']);
  assert.equal(await readNewSide('ignored/secret.txt'), null, 'only files in the diff are readable');
  assert.equal(await readNewSide('../outside.txt'), null);
  assert.equal(await readNewSide('fresh/link'), null, 'symlinks are not followed');
  assert.equal(await readNewSide('gone.txt'), null);
});

test('a file hash changes only when that file changes', async () => {
  const first = await collect(repo);
  await write('src/keep.txt', numbered(30, { 15: 'changed again' }));
  const second = await collect(repo);
  const hash = (result, p) => result.model.files.find((f) => f.path === p).hash;
  assert.notEqual(hash(first, 'src/keep.txt'), hash(second, 'src/keep.txt'));
  assert.equal(hash(first, 'gone.txt'), hash(second, 'gone.txt'));
  assert.notEqual(first.model.hash, second.model.hash);
});

test('staged changes and commit ranges read the right side', async () => {
  const staged = await collect(repo, { staged: true });
  assert.deepEqual(staged.model.files.map((f) => f.path), ['src/keep.txt', 'src/new name.txt']);
  assert.equal((await staged.readNewSide('src/keep.txt'))[14], 'changed 15', 'the index, not the working tree');

  git('commit', '-q', '-m', 'second');
  const range = await collect(repo, { target: 'HEAD~1..HEAD', context: 1 });
  assert.deepEqual(range.model.compare, { from: 'HEAD~1', to: 'HEAD' });
  assert.equal(range.model.files.find((f) => f.path === 'src/keep.txt').hunks[0].rows.length, 4, 'one line of context each side');
  assert.equal((await range.readNewSide('src/keep.txt'))[14], 'changed 15');

  const base = await collect(repo, { target: 'HEAD~1' });
  assert.equal(base.model.compare.to, 'working tree');
  assert.ok(base.model.files.some((f) => f.untracked));
});

test('bad input is reported as a git error', async () => {
  await assert.rejects(collect(repo, { target: 'no-such-branch' }), GitError);
  await assert.rejects(collect(repo, { target: '--output=/tmp/x' }), GitError);
  await assert.rejects(collect(os.tmpdir()), /not inside a git repository/);
});

test('files come in the order of the file tree: folders first, then files', () => {
  const tree = ['docs/format.md', 'src/lib/deep/x.js', 'src/lib/a.js', 'src/lib/b.js', 'src/a.js', 'src/z.js', 'src-old/a.js', 'CHANGELOG.md', 'README.md', 'package.json'];
  assert.deepEqual([...tree].reverse().sort(treeOrder), tree);
  assert.deepEqual([...tree].sort().sort(treeOrder), tree);
  assert.equal(treeOrder('a/b', 'a/b'), 0);
});

test('reading a change leaves the index alone, so it cannot get in the way of a commit', async () => {
  const index = path.join(repo, '.git', 'index');
  await utimes(path.join(repo, '.gitignore'), new Date(), new Date(2020, 1, 1)); // git would save the new time
  const before = await readFile(index);
  const { model } = await collect(repo);
  assert.ok((await readFile(index)).equals(before));
  assert.ok(!model.files.some((f) => f.path === '.gitignore'), 'a new time alone is no change');
});

test('files that are too large or no text are listed without their content', async (t) => {
  t.after(() => rm(path.join(repo, 'large.txt'), { force: true }));
  await write('large.txt', 'x'.repeat(1024 * 1024 + 1));
  const { model, readNewSide } = await collect(repo);
  const large = model.files.find((f) => f.path === 'large.txt');
  assert.deepEqual([large.tooLarge, large.hunks], [true, []]);
  assert.equal(await readNewSide('large.txt'), null);
});

test('a changed submodule is one file, whatever git is told to print for it', async (t) => {
  const inner = path.join(repo, 'inner');
  t.after(() => rm(inner, { recursive: true, force: true, maxRetries: 10 }));
  const commit = () => git('-C', inner, 'commit', '-q', '--allow-empty', '-m', 'inside');
  git('init', '-q', inner);
  commit();
  git('-c', 'advice.addEmbeddedRepo=false', 'add', 'inner');
  git('commit', '-q', '-m', 'with a submodule');
  commit();
  for (const format of ['log', 'diff', 'short']) {
    git('config', 'diff.submodule', format);
    const file = (await collect(repo)).model.files.find((f) => f.path === 'inner');
    assert.match(file?.hunks[0].rows[1].s ?? '', /^Subproject commit /, format);
  }
});

test('a repository without commits is compared with an empty tree, also with SHA-256', async (t) => {
  for (const format of ['sha1', 'sha256']) {
    const fresh = path.join(repo, `fresh-${format}`);
    t.after(() => rm(fresh, { recursive: true, force: true, maxRetries: 10 }));
    git('init', '-q', `--object-format=${format}`, fresh);
    await writeFile(path.join(fresh, 'a.txt'), 'one\n');
    git('-C', fresh, 'add', 'a.txt');
    for (const staged of [false, true]) {
      const { model } = await collect(fresh, { staged });
      assert.deepEqual([model.compare.from, model.files.map((f) => f.path)], ['empty tree', ['a.txt']], format);
    }
  }
});
