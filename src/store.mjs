// Session state under <git dir>/difficode, so it never shows up in the working tree or in a diff.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Windows refuses to replace a file while another process, such as `difficode wait`, is reading it.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
async function replace(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (attempt === 40 || !BUSY.has(err.code)) {
        await rm(from, { force: true });
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

let writes = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

const LOCK = 'start.lock';
/** Longer than a start takes. After a crash the process id in the lock can belong to another program. */
const LOCK_EXPIRES_MS = 30_000;
/** A draft that could not be read, set aside for its owner. */
export const SET_ASIDE = /^draft-unreadable-\d+\.json$/;

/** The git directory of an open review is gone, as after `git worktree remove`. */
export class RemovedError extends Error {}

/** Makes the folder of the store, but never the git directory around it: what the user removed stays removed. */
export async function makeFolder(dir) {
  try {
    await mkdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') throw new RemovedError(`${path.dirname(dir)} was removed, so this review can no longer be saved.`, { cause: err });
    if (err.code !== 'EEXIST') throw err;
  }
}

export function openStore(gitDir) {
  const dir = path.join(gitDir, 'difficode');
  const at = (name) => path.join(dir, name);
  return {
    dir,
    path: at,
    /** Parsed JSON, or null when the file is missing or unreadable. */
    async readJson(name) {
      try {
        return JSON.parse(await readFile(at(name), 'utf8'));
      } catch {
        return null;
      }
    },
    /** Whether another process is replacing the session right now. */
    async starting() {
      const [text, info] = await Promise.all([readFile(at(LOCK), 'utf8').catch(() => null), stat(at(LOCK)).catch(() => null)]);
      if (text === null || !info || Date.now() - info.mtimeMs > LOCK_EXPIRES_MS) return false;
      return text === '' || alive(Number(text)); // empty: it was made a moment ago
    },
    /** Runs `work` while no other process does the same for this repository. */
    async alone(work, patienceMs = 12_000) {
      const until = Date.now() + patienceMs;
      for (;;) {
        try {
          await writeFile(at(LOCK), String(process.pid), { flag: 'wx' });
          break;
        } catch (err) {
          // Windows refuses a file that is just being deleted.
          if (err.code !== 'EEXIST' && !(process.platform === 'win32' && BUSY.has(err.code))) throw err;
          if (Date.now() > until) throw new Error('another review is being started here, and does not get done.', { cause: err });
          if (!(await this.starting())) await rm(at(LOCK), { force: true }).catch(() => {});
          await sleep(50);
        }
      }
      try {
        return await work();
      } finally {
        await rm(at(LOCK), { force: true });
      }
    },
    /** Moves a damaged draft out of the way, so that it is neither overwritten nor deleted. Its new name, or null when all is well. */
    async setAsideDamaged() {
      let text;
      for (let attempt = 1; text === undefined; attempt++) {
        try {
          text = await readFile(at('draft.json'), 'utf8');
        } catch (err) {
          if (err.code === 'ENOENT') return null;
          // Windows refuses to read a file while the open page replaces it.
          if (process.platform !== 'win32' || attempt === 40 || !BUSY.has(err.code)) throw err;
          await sleep(25);
        }
      }
      try {
        const draft = JSON.parse(text);
        if (draft && typeof draft === 'object') return null;
      } catch {
        // damaged
      }
      const name = `draft-unreadable-${Date.now()}.json`;
      await rename(at('draft.json'), at(name));
      return name;
    },
    async names() {
      return readdir(dir).catch(() => []);
    },
    async readText(name) {
      return readFile(at(name), 'utf8').catch(() => null);
    },
    /** Writes through a temporary file so a reader never sees half a file. */
    async write(name, content) {
      await makeFolder(dir);
      const tmp = at(`.${name}.${process.pid}.${++writes}.tmp`);
      await writeFile(tmp, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
      await replace(tmp, at(name));
    },
    async remove(name) {
      await rm(at(name), { force: true });
    },
    /** Deletes everything but the names in `keep`, and the directory too when nothing is kept. False when there was nothing. */
    async clear(keep = []) {
      const names = (await this.names()).filter((name) => !keep.includes(name));
      const options = { recursive: true, force: true, maxRetries: 10 };
      for (const name of names) await rm(at(name), options);
      if (!keep.length) await rm(dir, options);
      return names.length > 0;
    },
  };
}
