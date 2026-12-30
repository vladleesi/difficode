// Session state under <git dir>/difficode, so it never shows up in the working tree or in a diff.

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
    async readText(name) {
      return readFile(at(name), 'utf8').catch(() => null);
    },
    /** Writes through a temporary file so a reader never sees half a file. */
    async write(name, content) {
      await mkdir(dir, { recursive: true });
      const tmp = at(`.${name}.${process.pid}.${++writes}.tmp`);
      await writeFile(tmp, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
      await replace(tmp, at(name));
    },
    async remove(name) {
      await rm(at(name), { force: true });
    },
    /** Deletes everything but the names in `keep`, and the directory too when nothing is kept. False when there was nothing. */
    async clear(keep = []) {
      const names = (await readdir(dir).catch(() => [])).filter((name) => !keep.includes(name));
      const options = { recursive: true, force: true, maxRetries: 10 };
      for (const name of names) await rm(at(name), options);
      if (!keep.length) await rm(dir, options);
      return names.length > 0;
    },
  };
}
