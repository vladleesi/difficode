// A repository under review by the real command, opened in the real page.
import { expect, test as base } from '@playwright/test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/difficode.mjs', import.meta.url));
const lines = (change = {}) => Array.from({ length: 60 }, (_, i) => change[i + 1] ?? `const n${i + 1} = ${i + 1};`).join('\n') + '\n';

export const test = base.extend({
  /** How long a submitted review can be taken back. */
  undoSeconds: ['10', { option: true }],
  /** Adds a folder and a file of every other kind: renamed, deleted, binary, long. */
  everyKind: [false, { option: true }],
  /** Adds 60 new files, more than the page draws at once. */
  manyFiles: [false, { option: true }],
  /** A repository with two changed files, reviewed by a running `difficode`. */
  review: async ({ page, undoSeconds, everyKind, manyFiles }, use) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-e2e-'));
    const repo = path.join(tmp, 'shop');
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(path.join(repo, 'app.js'), lines());
    const src = path.join(repo, 'src', 'lib');
    if (everyKind) {
      await mkdir(src, { recursive: true });
      await writeFile(path.join(src, 'long.js'), Array.from({ length: 200 }, (_, i) => `step(${i + 1});`).join('\n') + '\n');
      await writeFile(path.join(src, 'before.js'), lines());
      await writeFile(path.join(src, 'gone.js'), 'export const gone = true;\n');
      await writeFile(path.join(repo, 'logo.bin'), Buffer.from([0, 1, 2, 3]));
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    await writeFile(path.join(repo, 'app.js'), lines({ 30: 'const total = sum(30);', 31: 'const tax = total * 0.2; // see "rates"' }));
    await writeFile(path.join(repo, 'new.js'), 'export const added = true;\n');
    if (everyKind) {
      await writeFile(path.join(src, 'long.js'), Array.from({ length: 200 }, (_, i) => (i === 149 ? 'step(0);' : `step(${i + 1});`)).join('\n') + '\n');
      await rename(path.join(src, 'before.js'), path.join(src, 'after.js'));
      await rm(path.join(src, 'gone.js'));
      await writeFile(path.join(repo, 'logo.bin'), Buffer.from([0, 1, 2, 4]));
      git('add', '-A');
    }
    if (manyFiles) {
      for (let i = 0; i < 60; i++) await writeFile(path.join(repo, `part-${i}.js`), lines(i === 40 ? { 40: 'const needle = 40;' } : {}));
    }
    const notes = path.join(tmp, 'notes.json');
    await writeFile(notes, JSON.stringify([{ path: 'app.js', line: 31, body: 'Is 20% right?' }]));

    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

    let child;
    let done;
    let link;
    const run = async (port) => {
      child = spawn(process.execPath, [BIN, '--port', port, '--undo', undoSeconds, '--summary', 'Adds tax.', '--notes', notes], { cwd: repo });
      const output = { stdout: '', stderr: '' };
      child.stdout.setEncoding('utf8').on('data', (s) => (output.stdout += s));
      child.stderr.setEncoding('utf8').on('data', (s) => (output.stderr += s));
      done = new Promise((resolve) => child.on('close', (code) => resolve({ code, ...output })));
      await expect.poll(() => output.stderr, { timeout: 15_000 }).toContain('/open/');
      link = /http:\S+/.exec(output.stderr)[0];
    };
    const open = async () => {
      await run('0');
      await page.goto(link);
      await expect(page.locator('.file')).toHaveCount(everyKind ? 6 : manyFiles ? 62 : 2);
      // A tab with a history cannot close itself, so the tests can look at it after sending.
      await page.evaluate(() => history.pushState(null, '', '/'));
    };
    await open();
    /** What the agent does after a review: changes app.js, answers, and opens the next one. */
    const nextRound = async (change, answers) => {
      await done;
      await writeFile(path.join(repo, 'app.js'), lines(change));
      await writeFile(notes, JSON.stringify(answers));
      await open();
    };

    /** The command ends and is started again on the same port. `meanwhile` happens while it is gone. Returns the new link. */
    const restart = async (meanwhile) => {
      child.kill();
      await done;
      await meanwhile();
      await run(new URL(link).port);
      return link;
    };

    /** What the agent does once the work is done. The open page is left first. Returns what the command says. */
    const clean = async () => {
      await page.goto('about:blank');
      child.kill();
      await done;
      return spawnSync(process.execPath, [BIN, 'clean'], { cwd: repo, encoding: 'utf8' }).stderr;
    };

    const expected = [];
    /** The agent keeps working while the review is open. */
    const edit = (change) => writeFile(path.join(repo, 'app.js'), lines(change));
    await use({ get done() { return done; }, nextRound, restart, edit, clean, expectError: (pattern) => expected.push(pattern) });

    // Taken before the server stops: a draft save still on its way would fail after that.
    const logged = errors.filter((text) => !expected.some((pattern) => pattern.test(text)));
    child.kill();
    await done;
    await rm(tmp, { recursive: true, force: true, maxRetries: 10 });
    expect(logged, 'the page logged no errors').toEqual([]);
  },
});

export { expect };
