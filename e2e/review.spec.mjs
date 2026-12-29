// Drives the real command and the real page together, the way a reviewer uses them.
import { expect, test as base } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/difficode.mjs', import.meta.url));
const lines = (change = {}) => Array.from({ length: 60 }, (_, i) => change[i + 1] ?? `const n${i + 1} = ${i + 1};`).join('\n') + '\n';

const test = base.extend({
  /** A repository with two changed files, reviewed by a running `difficode`. */
  review: async ({ page }, use) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-e2e-'));
    const repo = path.join(tmp, 'shop');
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    await writeFile(path.join(repo, 'app.js'), lines());
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    await writeFile(path.join(repo, 'app.js'), lines({ 30: 'const total = sum(30);', 31: 'const tax = total * 0.2;' }));
    await writeFile(path.join(repo, 'new.js'), 'export const added = true;\n');
    const notes = path.join(tmp, 'notes.json');
    await writeFile(notes, JSON.stringify([{ path: 'app.js', line: 31, body: 'Is 20% right?' }]));

    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

    const child = spawn(process.execPath, [BIN, '--port', '0', '--summary', 'Adds tax.', '--notes', notes], { cwd: repo });
    const run = { stdout: '', stderr: '' };
    child.stdout.setEncoding('utf8').on('data', (s) => (run.stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s) => (run.stderr += s));
    const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, ...run })));
    await expect.poll(() => run.stderr, { timeout: 15_000 }).toContain('/open/');
    await page.goto(/http:\S+/.exec(run.stderr)[0]);
    await expect(page.locator('.file')).toHaveCount(2);

    await use({ done });

    // Taken before the server stops: a draft save still on its way would fail after that.
    const logged = [...errors];
    child.kill();
    await done;
    await rm(tmp, { recursive: true, force: true, maxRetries: 10 });
    expect(logged, 'the page logged no errors').toEqual([]);
  },
});

const file = (page, name) => page.locator(`.file[aria-label="${name}"]`);
const newLine = (page, n) => file(page, 'app.js').locator('td.num.add').getByRole('button', { name: `Comment on line ${n}`, exact: true });

test('comment, reply, view, undo and send', async ({ page, review }) => {
  expect(new URL(page.url()).pathname, 'the token leaves the address bar').toBe('/');
  await expect(page.getByText('Adds tax.')).toBeVisible();

  // Drag across two line numbers for a range.
  const from = await newLine(page, 30).boundingBox();
  const to = await newLine(page, 31).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.composer .range')).toHaveText('Lines 30–31');
  await page.locator('.composer textarea').fill('Name the rate.');
  await page.getByRole('button', { name: 'Add comment' }).click();

  const note = page.locator('.thread', { hasText: 'Is 20% right?' });
  await note.locator('.reply').fill('Yes, for now.');
  await note.getByRole('button', { name: 'Reply' }).click();
  await expect(note.getByText('Yes, for now.')).toBeVisible();

  await file(page, 'new.js').getByLabel('Viewed').check();
  await expect(page.locator('#progress-text')).toHaveText('1 of 2 viewed');

  // The draft is saved shortly after the last change and survives a reload.
  await page.waitForResponse((res) => res.url().endsWith('/api/draft') && res.ok());
  await page.reload();
  await expect(page.locator('#progress-text')).toHaveText('1 of 2 viewed');
  await expect(page.getByText('Name the rate.')).toBeVisible();

  const finish = async (summary) => {
    await page.locator('#finish').click();
    await expect(page.getByRole('radio', { name: 'Request changes' })).toBeChecked();
    await page.locator('#summary').fill(summary);
    await page.getByRole('button', { name: 'Submit review' }).click();
    await expect(page.getByRole('heading', { name: 'Review submitted' })).toBeVisible();
  };
  await finish('First try.');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#outbox')).toBeHidden();
  await finish('Extract the rate.');
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByRole('heading', { name: 'Sent to agent' })).toBeVisible();

  const { code, stdout } = await review.done;
  expect(code).toBe(0);
  expect(stdout).toContain('# Code review: changes requested');
  expect(stdout).toContain('Extract the rate.');
  expect(stdout).not.toContain('First try.');
  expect(stdout).toContain('`app.js` lines 30–31');
  expect(stdout).toContain('**Reviewer:** Yes, for now.');
});

test('hidden lines open, and layout and theme are remembered', async ({ page, review }) => {
  await file(page, 'app.js').getByRole('button', { name: 'Show 26 unchanged lines' }).click();
  await expect(file(page, 'app.js').getByText('const n1 = 1;')).toBeVisible();

  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.locator('#theme').click();
  await page.getByRole('button', { name: 'Split' }).click();
  await expect(file(page, 'app.js').locator('table.split')).toBeVisible();
  await page.reload();
  await expect(file(page, 'app.js').locator('table.split')).toBeVisible();
  expect(await theme()).not.toBe(before);
});

test('keyboard shortcuts work, and deleting takes a second click', async ({ page, review }) => {
  await page.keyboard.press('v');
  await expect(page.locator('#progress-text')).toHaveText('1 of 2 viewed');
  await page.keyboard.press('v');
  await page.keyboard.press('c');
  await page.keyboard.type('Whole file note');
  await page.keyboard.press('ControlOrMeta+Enter');

  const comment = page.locator('.comment', { hasText: 'Whole file note' });
  await comment.hover();
  await comment.getByRole('button', { name: 'Delete' }).click();
  await expect(comment.getByRole('button', { name: 'Delete for good?' })).toBeVisible();
  await page.locator('#filter').click();
  await comment.hover();
  await expect(comment.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();

  // Moving on with the keyboard disarms it as well.
  await comment.getByRole('button', { name: 'Delete', exact: true }).click();
  await comment.locator('xpath=ancestor::article').locator('.reply').focus();
  await comment.hover();
  await comment.getByRole('button', { name: 'Delete', exact: true }).click();
  await comment.getByRole('button', { name: 'Delete for good?' }).click();
  await expect(comment).toHaveCount(0);
});

test('a comment box opened near the bottom of the window is fully visible', async ({ page, review }) => {
  const button = newLine(page, 31);
  const box = await button.boundingBox();
  await page.setViewportSize({ width: 1280, height: Math.ceil(box.y + box.height + 10) });
  await button.click();
  await expect(page.locator('.composer')).toBeInViewport({ ratio: 1 });
  await page.keyboard.type('Visible.');
  await page.keyboard.press('Escape');
  await expect(page.locator('.composer')).toHaveCount(0);
});

base('the landing page shows the install command and switches theme', async ({ page }) => {
  await page.goto(new URL('../site/index.html', import.meta.url).href);
  await expect(page.locator('#install-command')).toHaveText('npm install -g github:vladleesi/difficode');
  const before = await page.locator('html').getAttribute('data-theme');
  await page.getByRole('button', { name: /Switch to/ }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', before);
});
