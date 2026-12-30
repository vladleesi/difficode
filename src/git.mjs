// Reads the change under review from git. Nothing here writes to the repository or its index.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { fitsDiff, parseDiff, unquote } from './diff.mjs';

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

/** The contents of several objects from one git process, as text. Null for one that is missing, no file, or too large. */
function catFiles(cwd, ids) {
  return new Promise((resolve) => {
    const child = spawn('git', ['cat-file', '--batch'], { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const chunks = [];
    child.on('error', () => resolve(ids.map(() => null)));
    child.stdin.on('error', () => {}); // it ended early, and what is missing counts as not readable
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('close', () => {
      const all = Buffer.concat(chunks);
      let at = 0;
      resolve(
        ids.map(() => {
          const end = all.indexOf(10, at);
          if (end < 0) return null;
          const [, type, size] = all.toString('utf8', at, end).split(' ');
          at = end + 1;
          if (size === undefined) return null;
          const data = all.subarray(at, at + Number(size));
          at += Number(size) + 1;
          return type === 'blob' && data.length === Number(size) && data.length <= MAX_TEXT_BYTES ? data.toString('utf8') : null;
        }),
      );
    });
    child.stdin.end(ids.map((id) => `${id}\n`).join(''));
  });
}

/** Reads objects by id. What is asked for at the same time shares a process: one for each file takes long for many. */
function objectReader(cwd) {
  let waiting = [];
  const flush = async () => {
    const asked = waiting;
    waiting = [];
    const texts = await catFiles(cwd, asked.map((a) => a.id));
    asked.forEach((a, i) => a.resolve(texts[i]));
  };
  return (id) => new Promise((resolve) => waiting.push({ id, resolve }) === 1 && setImmediate(flush));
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
 * @returns the review model served to the page, `readNewSide(path)` for context outside hunks, and what the next round
 *   needs to know: `base`, `rebasing`, `unmerged` (conflicts that `--staged` leaves out) and `continues(draft)`.
 */
export async function collect(cwd, spec = {}) {
  const top = await tryGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) throw new GitError(`${cwd} is not inside a git repository.`);
  const root = path.resolve(top);
  const gitDir = path.resolve(await git(root, ['rev-parse', '--absolute-git-dir']).then((s) => s.trim()));
  const head = await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const hasHead = head !== null;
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
    '--full-index',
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

  const patch = await git(root, [...diffArgs, '--']);
  let files = parseDiff(patch);
  // Lines of files start with a sign in a diff, so this one can only be from git itself.
  const unmerged = [...patch.matchAll(/^\* Unmerged path (.*)$/gm)].map((m) => unquote(m[1]));
  if (includeUntracked) {
    const listed = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
    const sha256 = head ? head.length === 64 : (await emptyTree()) === EMPTY_TREE_SHA256;
    let converted = null;
    let modes = null;
    const how = {
      algorithm: sha256 ? 'sha256' : 'sha1',
      // Some file systems call every file executable, and git is then told not to look.
      seesModes: () => (modes ??= tryGit(root, ['config', '--get', 'core.fileMode']).then((value) => value !== 'false')),
      convertsLineEnds: async (rel) => (await (converted ??= convertedFiles(root))).has(rel),
    };
    for (const rel of listed.split('\0')) {
      // A trailing slash is an untracked nested repository, which git lists as one entry.
      if (!rel || rel.endsWith('/')) continue;
      files.push(await untrackedFile(root, rel, how));
    }
  }
  files = onePerPath(files);
  files.sort((a, b) => treeOrder(a.path, b.path));

  const all = createHash('sha1');
  for (const f of files) {
    f.hash = createHash('sha1').update(JSON.stringify(shown(f))).digest('hex').slice(0, 16);
    all.update(f.path).update(f.hash);
  }

  const known = new Map(files.map((f) => [f.path, f]));
  const readObject = objectReader(root);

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
      // Git names no object for a file that was only renamed, or only got another mode.
      const object = newSide === 'index' ? `:0:${rel}` : `${newSide}:${rel}`;
      text = file.blob ? await readObject(file.blob) : await git(root, ['show', '--no-textconv', '--end-of-options', object]).catch(() => null);
      if (text === null || text.length > MAX_TEXT_BYTES) return null;
    }
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    if (fitsDiff(file, lines)) return lines;
    // Git can keep a file with CRLF as LF. The diff has its lines without the CR then, and so does everything else.
    const plain = lines.map((s) => (s.endsWith('\r') ? s.slice(0, -1) : s));
    return fitsDiff(file, plain) ? plain : lines;
  }

  /**
   * Whether the work of a stored draft goes on here. A branch that holds everything of the earlier one is the same work,
   * and so is a branch that is gone, because nobody can go back to it. That covers a detached HEAD, which has no branch.
   */
  async function continues(draft) {
    const ref = `refs/heads/${draft.branch}`;
    if (draft.branch === branch || (await tryGit(root, ['show-ref', '--verify', '--quiet', ref])) === null) return true;
    return (await tryGit(root, ['merge-base', '--is-ancestor', ref, 'HEAD'])) !== null;
  }

  return {
    root,
    gitDir,
    rebasing,
    unmerged,
    base: base === 'HEAD' ? head : base,
    continues,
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

/** What tells one version of a file's diff from another. `git add` alone changes nothing here. */
function shown(f) {
  const rows = f.hunks.flatMap((h) => h.rows);
  // Bytes that are no UTF-8 all look the same, and without rows there is nothing to look at.
  const unclear = !rows.length || rows.some((r) => r.s.includes('\uFFFD'));
  return [f.status, f.mode, f.oldPath, f.binary, f.tooLarge, rows, unclear ? f.blob : ''];
}

/**
 * Git lists a file that became a symlink twice, as deleted and as added, and so it does one that is no longer tracked
 * but still there. Everything else goes by path, so these become one changed file.
 */
function onePerPath(files) {
  const byPath = new Map();
  for (const f of files) {
    const { kind = 'file', ...file } = f;
    const other = byPath.get(f.path);
    if (!other) {
      byPath.set(f.path, { file, kind });
      continue;
    }
    const [gone, added] = f.status === 'deleted' ? [{ file, kind }, other] : [other, { file, kind }];
    const text = ({ file: { hunks } }) => JSON.stringify(hunks.flatMap((h) => h.rows.map((r) => [r.s, r.noEol])));
    if (added.file.untracked && gone.kind === added.kind && !added.file.binary && text(gone) === text(added)) {
      byPath.set(f.path, gone); // only git forgets it, and that is what a commit would say
      continue;
    }
    const rows = [...gone.file.hunks, ...added.file.hunks].flatMap((h) => h.rows);
    const { deletions } = gone.file;
    const { additions } = added.file;
    const hunks = rows.length ? [{ oldStart: 1, oldLines: deletions, newStart: 1, newLines: additions, section: '', rows }] : [];
    byPath.set(f.path, { kind: 'file', file: { ...added.file, status: 'modified', deletions, hunks } });
    if (gone.kind !== added.kind) byPath.get(f.path).file.mode = `${gone.kind} → ${added.kind}`;
  }
  return [...byPath.values()].map(({ file, kind }) => (kind === 'file' ? file : { ...file, mode: kind }));
}

/** The untracked files whose CRLF line ends git turns into LF, so that they read the same before and after `git add`. */
async function convertedFiles(root) {
  // Git's other words for "true", and "input", which is not one of them.
  const byDefault = /^(true|yes|on|input|0*[1-9]\d*)$/i.test((await tryGit(root, ['config', '--get', 'core.autocrlf'])) ?? '');
  const listed = (await tryGit(root, ['ls-files', '--others', '--exclude-standard', '--eol', '-z'])) ?? '';
  const names = new Set();
  for (const entry of listed.split('\0')) {
    const [, looks, attribute, name] = /w\/(\S*)\s+attr\/([^\t]*)\t(.*)$/s.exec(entry) ?? [];
    if (name === undefined || attribute.startsWith('-text')) continue;
    // Unless told that it is text, git leaves a file alone that does not look like it. One lone CR is enough for that.
    if (looks === '-text' && !/^text(?!=auto)|^eol/.test(attribute)) continue;
    if (attribute.trim() || byDefault) names.add(name);
  }
  return names;
}

async function untrackedFile(root, rel, { algorithm, seesModes, convertsLineEnds }) {
  const file = { path: rel, status: 'added', untracked: true, binary: false, additions: 0, deletions: 0, hunks: [] };
  const blobId = (data) => createHash(algorithm).update(`blob ${data.length}\0`).update(data).digest('hex');
  const abs = path.resolve(root, rel);
  const info = await lstat(abs).catch(() => null);
  if (!info) return file;
  let text;
  if (info.isSymbolicLink()) {
    text = await readlink(abs);
    file.kind = 'symlink';
    file.blob = blobId(Buffer.from(text));
  } else if (!info.isFile()) {
    return file;
  } else if (info.size > MAX_TEXT_BYTES) {
    file.tooLarge = true;
    file.blob = `${info.size}-${info.mtimeMs}`;
    return file;
  } else {
    let data = await readFile(abs);
    if (info.mode & 0o100 && (await seesModes())) file.kind = 'executable';
    file.binary = data.subarray(0, 8000).includes(0);
    if (!file.binary && data.includes('\r\n') && (await convertsLineEnds(rel))) {
      data = Buffer.from(data.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
    }
    file.blob = blobId(data);
    if (file.binary) return file;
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
