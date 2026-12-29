// Session state under <git dir>/difficode, so it never shows up in the working tree or in a diff.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
      const tmp = at(`.${name}.${process.pid}.tmp`);
      await writeFile(tmp, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
      await rename(tmp, at(name));
    },
    async remove(name) {
      await rm(at(name), { force: true });
    },
  };
}
