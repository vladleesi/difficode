// The playground on the website: the real page, with a sample change instead of a server.
import AxeBuilder from '@axe-core/playwright';
import { expect, test as base } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildDemo } from '../scripts/build-demo.mjs';
import { serveSite } from '../scripts/serve-site.mjs';

const test = base.extend({
  demo: [
    async ({}, use) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'difficode-e2e-demo-'));
      await buildDemo(dir);
      const server = await serveSite(0, `${dir}${path.sep}`);
      await use(`http://127.0.0.1:${server.address().port}/`);
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    },
    { scope: 'worker' },
  ],
});

test('a visitor can review the sample and sees what an agent would get', async ({ page, demo }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(err.message));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('request', (request) => !request.url().startsWith(demo) && problems.push(`asked ${request.url()}`));
  await page.goto(demo);
  await expect(page.locator('.file').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Demo: get difficode' })).toHaveAttribute('href', '../');

  await page.keyboard.press('c');
  await page.keyboard.type('Name this constant.');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.locator('#finish').click();
  await page.getByText('Request changes').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByRole('heading', { name: 'Review sent' })).toBeVisible();
  const { markdown } = await page.evaluate(() => window.DifficodeDemo.state());
  expect(markdown).toMatch(/^# Code review: changes requested\n/);
  expect(markdown).toContain('- **Reviewer:** Name this constant.');
  expect(markdown).toContain('## Next round');
  expect(problems).toEqual([]);
});

test('the playground fits a phone and passes the accessibility rules', async ({ page, demo }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(demo);
  await expect(page.locator('.file').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expect(page.locator('#finish')).toBeInViewport({ ratio: 1 });
  const { violations } = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
});

test('the button to finish is not cut off on the narrowest phones, and too long a comment is said', async ({ page, demo }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(demo);
  await expect(page.locator('.file').first()).toBeVisible();
  await page.keyboard.press('c');
  await page.locator('.composer textarea').fill('x'.repeat(20_001));
  await page.keyboard.press('ControlOrMeta+Enter');
  const { x, width } = await page.locator('#finish').boundingBox();
  expect(x + width).toBeLessThanOrEqual(320);
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await expect(page.locator('#finish-error')).toContainText('is longer than 20,000 characters');
});
