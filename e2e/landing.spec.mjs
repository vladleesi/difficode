import AxeBuilder from '@axe-core/playwright';
import { expect, test as base } from '@playwright/test';
import { serveSite } from '../scripts/serve-site.mjs';

const test = base.extend({
  /** The landing page, served the way GitHub Pages serves it. */
  site: [
    async ({}, use) => {
      const server = await serveSite();
      await use(`http://127.0.0.1:${server.address().port}/`);
      server.closeAllConnections();
      server.close();
    },
    { scope: 'worker' },
  ],
});
const video = (page) => page.locator('.player video');
const time = (page) => video(page).evaluate((v) => v.currentTime);

test('the install command is shown and can be copied', async ({ page, site, browserName }) => {
  await page.goto(site);
  await expect(page.locator('#install-command')).toHaveText('npm install -g github:vladleesi/difficode');
  if (browserName === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#copy').click();
  await expect(page.locator('#copy')).toHaveText(/Copied|Selected/);
  if (browserName === 'chromium') {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npm install -g github:vladleesi/difficode');
  }
  await expect(page.locator('#copy')).toHaveText('Copy');
});

test('the theme follows the system until it is switched, and again after switching back', async ({ page, site }) => {
  const theme = () => page.locator('html').getAttribute('data-theme');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(site);
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  expect(await theme()).toBe('dark');
  await page.reload();
  expect(await theme(), 'the choice is remembered').toBe('dark');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
});

/** Playwright's WebKit has no video decoder on every system. */
const decodes = (page) => video(page).evaluate((v) => [...v.querySelectorAll('source')].some((s) => v.canPlayType(s.type) === 'probably' || (v.canPlayType(s.type) === 'maybe' && s.type === 'video/mp4')));

test('the recording is fetched only once it is on screen', async ({ page, site }) => {
  const films = [];
  page.on('request', (r) => /review\.(webm|mp4)/.test(r.url()) && films.push(r.url()));
  await page.goto(site);
  await expect(page.getByRole('heading', { name: 'A review with Claude Code' })).not.toBeInViewport();
  await page.waitForLoadState('networkidle');
  expect(films).toEqual([]);
  await page.getByRole('link', { name: 'Watch a review' }).click();
  await expect(video(page)).toBeInViewport({ ratio: 0.9 });
  await expect.poll(() => films.length).toBeGreaterThan(0);
});

test('the recording loops on screen, rests off screen, and stays paused when asked', async ({ page, site }) => {
  await page.goto(site);
  test.skip(!(await decodes(page)), 'this browser cannot decode the recording');
  const paused = () => video(page).evaluate((v) => v.paused);
  const top = () => page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await expect(video(page)).not.toHaveAttribute('controls');
  await video(page).scrollIntoViewIfNeeded();
  await expect.poll(() => time(page)).toBeGreaterThan(0.2);

  await video(page).evaluate((v) => (v.currentTime = v.duration - 0.3));
  await expect.poll(() => time(page), 'it starts over').toBeLessThan(5);
  expect(await paused()).toBe(false);

  await top();
  await expect.poll(paused, 'it rests off screen').toBe(true);
  await video(page).scrollIntoViewIfNeeded();
  await expect.poll(paused, 'it goes on when it is back').toBe(false);

  await page.getByRole('button', { name: 'Pause the recording' }).click();
  await expect(page.getByRole('button', { name: 'Play the recording' })).toBeVisible();
  await top();
  await video(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  expect(await paused(), 'a pause by hand lasts').toBe(true);
});

test('the link to the recording scrolls smoothly, or jumps with reduced motion', async ({ page, site }) => {
  /** Every scroll position on the way from the top to the recording. */
  const stops = async (reducedMotion) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto(site);
    await page.evaluate(() => {
      window.stops = [];
      addEventListener('scroll', () => window.stops.push(Math.round(scrollY)));
    });
    await page.getByRole('link', { name: 'Watch a review' }).click();
    await expect.poll(() => page.evaluate(() => Math.abs(document.getElementById('film').getBoundingClientRect().top) < 2)).toBe(true);
    return page.evaluate(() => new Set(window.stops).size);
  };
  expect(await stops('no-preference')).toBeGreaterThan(3);
  expect(await stops('reduce')).toBeLessThanOrEqual(1);
});

test('with reduced motion the recording waits for a click', async ({ page, site }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(site);
  await video(page).scrollIntoViewIfNeeded();
  await expect(video(page)).toBeInViewport({ ratio: 0.9 });
  await page.waitForTimeout(700);
  expect(await video(page).evaluate((v) => v.paused)).toBe(true);
  expect(await time(page)).toBe(0);
  if (!(await decodes(page))) return;
  await page.getByRole('button', { name: 'Play the recording' }).click();
  await expect.poll(() => time(page)).toBeGreaterThan(0.2);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('the page still shows the command and a video with controls', async ({ page, site }) => {
    await page.goto(site);
    await expect(page.locator('#install-command')).toBeVisible();
    await expect(page.locator('#theme')).toBeHidden();
    await expect(video(page)).toHaveAttribute('controls');
  });
});

for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1440, 900]]) {
  test(`each part fills one screen at ${width} by ${height}`, async ({ page, site }) => {
    await page.setViewportSize({ width, height });
    await page.goto(site);
    await page.evaluate(() => document.fonts.ready);
    const size = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      parts: [...document.querySelectorAll('main > section')].map((s) => Math.round(s.getBoundingClientRect().height)),
    }));
    expect(size.wide).toBeLessThanOrEqual(0);
    expect(size.parts).toEqual([height, height]);
  });
}

for (const colorScheme of ['light', 'dark']) {
  test(`the ${colorScheme} page passes the accessibility rules`, async ({ page, site }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto(site);
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`))).toEqual([]);
  });
}
