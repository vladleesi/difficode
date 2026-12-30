// Copies of the files under review, so the next round can show what changed since the last one.
// `now` holds this session. When its review is sent it becomes `seen`, which the next session compares with.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDiff } from './diff.mjs';
import { git } from './git.mjs';

const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const sha1 = (text) => createHash('sha1').update(text).digest('hex');

/** False when the file was written again after the diff was read: the copy would not be what the reviewer saw. */
const fitsDiff = (file, lines) => file.hunks.every((h) => h.rows.every((r) => r.t === 'del' || lines[r.n - 1] === r.s));

/** The lines as the diff has them. With core.autocrlf the file on disk ends its lines in CRLF and the diff does not. */
function linesOfDiff(file, lines) {
  if (!lines || fitsDiff(file, lines)) return lines;
  const plain = lines.map((s) => (s.endsWith('\r') ? s.slice(0, -1) : s));
  return fitsDiff(file, plain) ? plain : null;
}

/** Copies the new side of every file in the diff to `now`. A file without a readable text is only listed. */
export async function takeSnapshot(dir, model, readNewSide) {
  const now = path.join(dir, 'now');
  await rm(now, { recursive: true, force: true });
  await mkdir(now, { recursive: true });
  const files = {};
  let total = 0;
  const queue = [...model.files];
  const work = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const entry = (files[f.path] = { status: f.status, mode: f.mode ?? '', digest: f.blob ?? '' });
      if (f.blob) continue;
      const lines = linesOfDiff(f, await readNewSide(f.path));
      if (!lines) continue;
      const text = lines.map((s) => `${s}\n`).join('');
      if ((total += text.length) > MAX_TOTAL_BYTES) continue;
      entry.digest = sha1(text);
      entry.text = true;
      // Named by a hash: a path from the repository never decides where something is written.
      await writeFile(path.join(now, sha1(f.path)), text);
    }
  };
  await Promise.all(Array.from({ length: 8 }, work));
  await writeFile(path.join(now, 'files.json'), JSON.stringify({ branch: model.branch, files }));
}

/** The review of this session was sent: the next one compares with what it showed. */
export async function keepSnapshot(dir) {
  await rm(path.join(dir, 'seen'), { recursive: true, force: true });
  await rename(path.join(dir, 'now'), path.join(dir, 'seen'));
}

const listed = async (dir, name) => {
  try {
    return JSON.parse(await readFile(path.join(dir, name, 'files.json'), 'utf8'));
  } catch {
    return null;
  }
};

/**
 * What changed between the last sent review and this session. Null when there is nothing to compare with.
 * A file is 'same', has the hunks that changed, or is 'whole' when only its full diff can be shown: it is new here,
 * or one of the two has no text to compare.
 *
 * @returns {Promise<{ files: Record<string, 'same' | 'whole' | { hunks: object[], additions: number, deletions: number }>, gone: string[] } | null>}
 */
export async function changesSince(dir, model, context = 3) {
  const [seen, now] = [await listed(dir, 'seen'), await listed(dir, 'now')];
  if (!seen || !now || seen.branch !== model.branch) return null;
  const known = (p) => Object.hasOwn(seen.files, p);
  if (!model.files.some((f) => known(f.path))) return null;

  const files = {};
  const changed = new Map();
  for (const { path: p } of model.files) {
    const [then, here] = [known(p) ? seen.files[p] : null, now.files[p]];
    files[p] = 'whole';
    if (!then || then.mode !== here.mode) continue;
    if (then.digest && then.digest === here.digest) files[p] = 'same';
    else if (then.text && here.text) changed.set(sha1(p), p);
    else if (then.status === 'deleted' && here.status === 'deleted') files[p] = 'same';
  }
  if (changed.size) {
    const args = ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--text'];
    const prefix = ['--src-prefix=a/', '--dst-prefix=b/', `--unified=${context}`, '--', 'seen', 'now'];
    // git reports a difference with exit code 1.
    const patch = await git(dir, ['-c', 'core.autocrlf=false', ...args, ...prefix], { okCodes: [0, 1] });
    for (const f of parseDiff(patch)) {
      const p = changed.get(path.posix.basename(f.path));
      if (p && f.status === 'modified' && f.hunks.length) files[p] = { hunks: f.hunks, additions: f.additions, deletions: f.deletions };
    }
  }
  const here = new Set(model.files.map((f) => f.path));
  return { files, gone: Object.keys(seen.files).filter((p) => !here.has(p)) };
}
