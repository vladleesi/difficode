import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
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

/** A repository of its own, with one commit of `files`. */
async function makeRepo(t, name, files) {
  const dir = path.join(repo, name);
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10 }));
  git('init', '-q', '-b', 'main', dir);
  const put = (file, content) => writeFile(path.join(dir, file), content);
  for (const [file, content] of Object.entries(files)) await put(file, content);
  const run = (...args) => git('-C', dir, ...args);
  run('add', '-A');
  run('commit', '-q', '-m', 'base');
  return { dir, put, run };
}
const only = ({ model }) => {
  assert.equal(model.files.length, 1, model.files.map((f) => f.path).join());
  return model.files[0];
};

test('a file that becomes a symlink, or is no longer tracked, is one changed file', async (t) => {
  const { dir, put, run } = await makeRepo(t, 'twice', { 'note.md': 'one\ntwo\n' });
  run('rm', '-q', '--cached', 'note.md');
  const kept = only(await collect(dir));
  assert.deepEqual([kept.status, kept.additions, kept.deletions], ['deleted', 0, 2], 'the same text: a commit deletes it');
  await put('note.md', 'one\n2\n');
  const untracked = only(await collect(dir));
  assert.deepEqual([untracked.status, untracked.additions, untracked.deletions, untracked.mode], ['modified', 2, 2, undefined]);
  assert.deepEqual(untracked.hunks[0].rows.map((r) => [r.t, r.o ?? r.n, r.s]), [['del', 1, 'one'], ['del', 2, 'two'], ['add', 1, 'one'], ['add', 2, '2']]);

  await rm(path.join(dir, 'note.md'));
  await symlink('other.md', path.join(dir, 'note.md'));
  run('add', '-A');
  const linked = only(await collect(dir));
  assert.deepEqual([linked.status, linked.mode, linked.additions, linked.deletions], ['modified', 'file → symlink', 1, 2]);
});

test('git add changes neither a file nor its hash, also with CRLF that git converts', async (t) => {
  const { dir, put, run } = await makeRepo(t, 'added', { 'base.txt': 'x\n', '.gitattributes': 'raw.txt -text\n' });
  run('config', 'core.autocrlf', 'true');
  await put('plain.txt', 'a\nb\n');
  await put('windows.txt', 'a\r\nb\r\n');
  await put('raw.txt', 'a\r\nb\r\n');
  await put('odd.txt', 'a\rb\r\n');
  await put('data.bin', Buffer.from([0, 13, 10]));
  await symlink('plain.txt', path.join(dir, 'link'));
  const before = await collect(dir);
  run('add', '-A');
  const after = await collect(dir);
  const hashes = ({ model }) => model.files.map((f) => [f.path, f.hash, f.mode]);
  assert.equal(before.model.files.length, 6);
  assert.deepEqual(hashes(after), hashes(before));
  assert.deepEqual(await after.readNewSide('windows.txt'), ['a', 'b'], 'the lines of the diff');
  const raw = after.model.files.find((f) => f.path === 'raw.txt');
  assert.deepEqual(raw.hunks[0].rows.map((r) => r.s), ['a\r', 'b\r'], 'git leaves this one alone');
  run('rm', '-q', '-r', '--cached', 'windows.txt');
  run('config', 'core.autocrlf', 'Yes');
  assert.deepEqual(hashes(await collect(dir)), hashes(before), 'another way to write true');
});

test('a new executable is named, and bytes that are no text tell versions apart', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, put, run } = await makeRepo(t, 'bytes', { 'latin.txt': 'x\n' });
  await put('latin.txt', Buffer.from([0xa3, 10]));
  const pound = only(await collect(dir)).hash;
  await put('latin.txt', Buffer.from([0xa5, 10]));
  assert.notEqual(only(await collect(dir)).hash, pound);
  run('commit', '-qam', 'latin');
  await put('run.sh', 'exit\n');
  const plain = only(await collect(dir));
  await chmod(path.join(dir, 'run.sh'), 0o755);
  const executable = only(await collect(dir));
  assert.deepEqual([plain.mode, executable.mode], [undefined, 'executable']);
  assert.notEqual(plain.hash, executable.hash);
  run('add', '-A');
  assert.equal(only(await collect(dir)).hash, executable.hash);
  run('config', 'core.fileMode', 'false');
  run('rm', '-q', '--cached', 'run.sh');
  assert.equal(only(await collect(dir)).mode, undefined, 'git was told not to look at it');
});

test('many files of a commit are read together, each with its own text', async (t) => {
  const files = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}.txt`, `text ${i}\n`]));
  const { dir, put, run } = await makeRepo(t, 'many', files);
  for (let i = 0; i < 150; i++) await put(`f${i}.txt`, `text ${i}\nmore ${i} é\n`);
  await put('0:f1.txt', 'an odd name\n').catch(() => {}); // Windows has no such names
  run('add', '-A');
  for (const spec of [{ staged: true }, { target: 'HEAD~1..HEAD' }]) {
    if (spec.target) run('commit', '-q', '-m', 'more');
    const { model, readNewSide } = await collect(dir, spec);
    const texts = await Promise.all(model.files.map((f) => readNewSide(f.path)));
    model.files.forEach((f, i) => assert.deepEqual(texts[i], f.hunks.flatMap((h) => h.rows.filter((r) => r.t !== 'del').map((r) => r.s)), f.path));
  }
});

test('conflicts that --staged leaves out are named', async (t) => {
  const { dir, put, run } = await makeRepo(t, 'conflict', { 'a file.txt': 'base\n' });
  run('switch', '-qc', 'other');
  await put('a file.txt', 'theirs\n');
  run('commit', '-qam', 'theirs');
  run('switch', '-q', 'main');
  await put('a file.txt', 'ours\n');
  run('commit', '-qam', 'ours');
  assert.throws(() => run('merge', 'other'));
  const { model, unmerged } = await collect(dir, { staged: true });
  assert.deepEqual([model.files, unmerged], [[], ['a file.txt']]);
});

test('work goes on in a new branch and after a commit without a branch, but not in another branch', async (t) => {
  const { dir, put, run } = await makeRepo(t, 'branches', { 'a.txt': 'x\n' });
  const draftOf = async () => {
    const { model } = await collect(dir);
    return { branch: model.branch };
  };
  const continues = async (draft) => (await collect(dir)).continues(draft);
  run('branch', 'older');
  await put('a.txt', 'y\n');
  run('commit', '-qam', 'main goes on');
  const main = await draftOf();
  run('switch', '-qc', 'feature');
  assert.equal(await continues(main), true, 'made from it');
  run('switch', '-q', 'older');
  assert.equal(await continues(main), false, 'other work');
  assert.equal(await continues({ branch: 'deleted-since' }), true, 'nobody can go back to it');
  run('switch', '-q', '--detach');
  const detached = await draftOf();
  await put('a.txt', 'z\n');
  run('commit', '-qam', 'no branch');
  assert.equal(await continues(detached), true);
});
