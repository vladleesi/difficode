// Reads the change under review from git. Nothing here writes to the repository or its index.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { parseDiff } from './diff.mjs';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_PATCH_BYTES = 256 * 1024 * 1024;

export class GitError extends Error {}

// Without the last one `git diff` locks the index to save the times of files, and an agent's commit can fail on that lock.
const CONFIG = ['core.quotepath=off', 'color.ui=never', 'diff.autoRefreshIndex=false'].flatMap((value) => ['-c', value]);

export function git(cwd, args, { okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...CONFIG, ...args],
      { cwd, maxBuffer: MAX_PATCH_BYTES, encoding: 'utf8', windowsHide: true },
      (err, stdout, stderr) => {
        if (err && err.code === 'ENOENT') return reject(new GitError('git is not installed or not on PATH.'));
        if (err && !okCodes.includes(err.code)) {
          return reject(new GitError((stderr || err.message).trim()));
        }
        resolve(stdout);
      },
    );
  });
}

async function tryGit(cwd, args) {
  try {
    return (await git(cwd, args)).trim();
  } catch (err) {
    if (err instanceof GitError) return null;
    throw err;
  }
}

async function resolveCommit(root, rev) {
  const sha = await tryGit(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
  if (!sha) throw new GitError(`"${rev}" is not a commit in this repository.`);
  return sha;
}

/** Absolute git directory of the repository that holds `cwd`. */
export async function findGitDir(cwd) {
  const dir = await tryGit(cwd, ['rev-parse', '--absolute-git-dir']);
  if (!dir) throw new GitError(`${cwd} is not inside a git repository.`);
  return path.resolve(dir);
}

/** Whether there is a commit before the last one. */
export async function hasParent(cwd) {
  return (await tryGit(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD~1'])) !== null;
}

/**
 * @param {string} cwd directory the command was started in
 * @param {{ staged?: boolean, target?: string, context?: number }} spec
 *   target: nothing (working tree against HEAD), a base revision, or a range `a..b` / `a...b`.
 * @returns the review model served to the page, `readNewSide(path)` for context outside hunks, and `rebasing`.
 */
export async function collect(cwd, spec = {}) {
  const top = await tryGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) throw new GitError(`${cwd} is not inside a git repository.`);
  const root = path.resolve(top);
  const gitDir = path.resolve(await git(root, ['rev-parse', '--absolute-git-dir']).then((s) => s.trim()));
  const hasHead = (await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])) !== null;
  // An old git does not know the question, and only SHA-1.
  const emptyTree = async () =>
    (await tryGit(root, ['rev-parse', '--show-object-format'])) === 'sha256' ? EMPTY_TREE_SHA256 : EMPTY_TREE;
  const branch =
    (await tryGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])) ||
    (await tryGit(root, ['rev-parse', '--short', 'HEAD'])) ||
    'no branch';

  // A rebase leaves the branch until it is done, so what is there meanwhile is not the change under review.
  const rebasing = (await Promise.all(['rebase-merge', 'rebase-apply'].map((name) => lstat(path.join(gitDir, name)).catch(() => null)))).some(Boolean);

  const context = Number.isInteger(spec.context) ? Math.min(Math.max(spec.context, 0), 200) : 3;
  const diffArgs = [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--submodule=short',
    '-M',
    `--unified=${context}`,
  ];

  let base;
  let newSide; // 'worktree' | 'index' | commit sha
  let compare;
  let includeUntracked = false;
  const range = spec.target ? /^(.*?)(\.\.\.?)(.*)$/.exec(spec.target) : null;

  if (spec.staged) {
    if (spec.target) throw new GitError('--staged reviews the index against HEAD and takes no revision.');
    base = hasHead ? 'HEAD' : await emptyTree();
    diffArgs.push('--cached', base);
    newSide = 'index';
    compare = { from: hasHead ? 'HEAD' : 'empty tree', to: 'staged changes' };
  } else if (range) {
    const from = range[1] || 'HEAD';
    const to = range[3] || 'HEAD';
    const fromSha = await resolveCommit(root, from);
    const toSha = await resolveCommit(root, to);
    if (range[2] === '...') {
      const mergeBase = await tryGit(root, ['merge-base', fromSha, toSha]);
      if (!mergeBase) throw new GitError(`${from} and ${to} share no history.`);
      base = mergeBase;
    } else {
      base = fromSha;
    }
    diffArgs.push(base, toSha);
    newSide = toSha;
    compare = { from, to };
  } else {
    if (spec.target) base = await resolveCommit(root, spec.target);
    else base = hasHead ? 'HEAD' : await emptyTree();
    diffArgs.push(base);
    newSide = 'worktree';
    includeUntracked = true;
    compare = { from: spec.target || (hasHead ? 'HEAD' : 'empty tree'), to: 'working tree' };
  }

  const files = parseDiff(await git(root, [...diffArgs, '--']));
  if (includeUntracked) {
    const listed = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
    for (const rel of listed.split('\0')) {
      // A trailing slash is an untracked nested repository, which git lists as one entry.
      if (!rel || rel.endsWith('/')) continue;
      files.push(await untrackedFile(root, rel));
    }
  }
  files.sort((a, b) => treeOrder(a.path, b.path));

  const all = createHash('sha1');
  for (const f of files) {
    f.hash = createHash('sha1').update(JSON.stringify(f)).digest('hex').slice(0, 16);
    all.update(f.path).update(f.hash);
  }

  const known = new Map(files.map((f) => [f.path, f]));

  /** New-side text of a file in the diff, as lines. Null when it has no readable new side. */
  async function readNewSide(rel) {
    const file = known.get(rel);
    if (!file || file.binary || file.status === 'deleted') return null;
    let text;
    if (newSide === 'worktree') {
      const abs = path.resolve(root, rel);
      if (!abs.startsWith(root + path.sep)) return null;
      const info = await lstat(abs).catch(() => null);
      if (!info || !info.isFile() || info.size > MAX_TEXT_BYTES) return null;
      text = await readFile(abs, 'utf8');
    } else {
      const object = newSide === 'index' ? `:${rel}` : `${newSide}:${rel}`;
      text = await git(root, ['show', '--no-textconv', '--end-of-options', object]).catch(() => null);
      if (text === null || text.length > MAX_TEXT_BYTES) return null;
    }
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  return {
    root,
    gitDir,
    rebasing,
    readNewSide,
    model: {
      repo: path.basename(root),
      branch,
      compare,
      hash: all.digest('hex').slice(0, 16),
      additions: files.reduce((sum, f) => sum + f.additions, 0),
      deletions: files.reduce((sum, f) => sum + f.deletions, 0),
      files,
    },
  };
}

/** The order of the file tree on the page: in every folder first its folders, then its files. */
export function treeOrder(a, b) {
  const [left, right] = [a.split('/'), b.split('/')];
  let i = 0;
  while (i < left.length - 1 && i < right.length - 1 && left[i] === right[i]) i++;
  const [leftIsFile, rightIsFile] = [i === left.length - 1, i === right.length - 1];
  if (leftIsFile !== rightIsFile) return leftIsFile ? 1 : -1;
  return left[i] < right[i] ? -1 : left[i] > right[i] ? 1 : 0;
}

async function untrackedFile(root, rel) {
  const file = { path: rel, status: 'added', untracked: true, binary: false, additions: 0, deletions: 0, hunks: [] };
  const abs = path.resolve(root, rel);
  const info = await lstat(abs).catch(() => null);
  if (!info) return file;
  let text;
  if (info.isSymbolicLink()) {
    text = await readlink(abs);
    file.mode = 'symlink';
  } else if (!info.isFile()) {
    return file;
  } else if (info.size > MAX_TEXT_BYTES) {
    file.tooLarge = true;
    file.blob = `${info.size}-${info.mtimeMs}`;
    return file;
  } else {
    const data = await readFile(abs);
    if (data.subarray(0, 8000).includes(0)) {
      file.binary = true;
      file.blob = createHash('sha1').update(data).digest('hex');
      return file;
    }
    text = data.toString('utf8');
  }
  if (text === '') return file;
  const lines = text.split('\n');
  const noEol = lines[lines.length - 1] !== '';
  if (!noEol) lines.pop();
  const rows = lines.map((s, i) => ({ t: 'add', n: i + 1, s }));
  if (noEol) rows[rows.length - 1].noEol = true;
  file.additions = rows.length;
  file.hunks.push({ oldStart: 1, oldLines: 0, newStart: 1, newLines: rows.length, section: '', rows });
  return file;
}
