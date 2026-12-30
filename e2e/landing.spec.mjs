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

test('the command is shown and can be copied', async ({ page, site, browserName }) => {
  const copy = page.locator('.hero .copy');
  await page.goto(site);
  await expect(page.locator('#install-command')).toHaveText('npx difficode');
  if (browserName === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await copy.click();
  await expect(copy).toHaveText(/Copied|Selected/);
  if (browserName === 'chromium') {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npx difficode');
  }
  await expect(copy).toHaveText('Copy');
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

/** Safari runs on macOS only. WebKit's builds for other systems stop at the end of a loop or do not start at #t. */
const notSafari = (browserName) => browserName === 'webkit' && process.platform !== 'darwin';

test('the recording starts by itself on the review page, loops, and stays paused when asked', async ({ page, site, browserName }) => {
  test.skip(notSafari(browserName), 'this WebKit loops videos differently from Safari');
  await page.goto(site);
  test.skip(!(await decodes(page)), 'this browser cannot decode the recording');
  const paused = () => video(page).evaluate((v) => v.paused);
  const scroll = (to) => page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), to);
  await expect(video(page)).not.toHaveAttribute('controls');
  await expect.poll(() => time(page), 'it starts where the browser opens').toBeGreaterThan(6.9);

  await video(page).evaluate((v) => (v.currentTime = v.duration - 0.3));
  await expect.poll(() => time(page), 'it starts over').toBeLessThan(5);
  await expect.poll(paused, 'it keeps playing').toBe(false);

  await scroll(5000);
  await expect.poll(paused, 'it rests off screen').toBe(true);
  await scroll(0);
  await expect.poll(paused, 'it goes on when it is back').toBe(false);

  await page.getByRole('button', { name: 'Pause the recording' }).click();
  await expect(page.getByRole('button', { name: 'Play the recording' })).toBeVisible();
  await scroll(5000);
  await scroll(0);
  await page.waitForTimeout(400);
  expect(await paused(), 'a pause by hand lasts').toBe(true);
});

test('links in the page scroll smoothly, or jump with reduced motion', async ({ page, site, browserName }) => {
  /** Every scroll position on the way from the top to the features. */
  const stops = async (reducedMotion) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto(site);
    await page.evaluate(() => {
      window.stops = [];
      addEventListener('scroll', () => window.stops.push(Math.round(scrollY)));
    });
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe(reducedMotion === 'reduce' ? 'auto' : 'smooth');
    await page.getByRole('link', { name: 'Features' }).click();
    // It stops under the header.
    await expect.poll(() => page.evaluate(() => Math.abs(document.getElementById('features').getBoundingClientRect().top - document.querySelector('.bar').offsetHeight) < 2)).toBe(true);
    return page.evaluate(() => new Set(window.stops).size);
  };
  const smooth = await stops('no-preference');
  // Counted where it is reliable: slow machines merge scroll events, and CI's Windows does not animate scrolling.
  if (browserName === 'chromium' && process.platform !== 'win32') expect(smooth).toBeGreaterThan(3);
  expect(await stops('reduce')).toBeLessThanOrEqual(1);
});

test('the header stays in place and its links lead to their parts', async ({ page, site }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(site);
  for (const [link, title] of [['Features', 'Reads like a pull request'], ['Agent setup', 'Set up your agent once'], ['Install', 'Install difficode and read the next change']]) {
    await page.getByRole('banner').getByRole('link', { name: link }).click();
    await expect(page.getByRole('heading', { name: title })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('banner')).toBeInViewport({ ratio: 1 });
  }
});

test('the demo is a button in the header, and links that leave the page open a new tab', async ({ page, site }) => {
  await page.goto(site);
  const demo = page.getByRole('banner').getByRole('link', { name: /demo/i });
  for (const width of [1440, 850, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(demo, `at ${width}`).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(demo).toBeHidden();
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(demo, 'in the menu of a small phone').toBeInViewport({ ratio: 1 });
  await expect(demo).toHaveAccessibleDescription('Opens in a new tab');
  const links = await page.locator('a').evaluateAll((all) => all.map((a) => ({ to: a.getAttribute('href'), target: a.target, rel: a.rel })));
  const inside = (to) => to.startsWith('#') || to === './';
  expect(links.filter(({ to, target, rel }) => (inside(to) ? target !== '' : target !== '_blank' || rel !== 'noopener'))).toEqual([]);
  // The demo itself is not part of this server, so any answer will do.
  const [opened] = await Promise.all([page.waitForEvent('popup'), demo.click()]);
  expect(opened.url()).toBe(`${site}demo/`);
  expect(page.url()).toBe(site);
});

test('on a phone the links are in a menu that closes after a choice', async ({ page, site }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(site);
  const link = page.getByRole('banner').getByRole('link', { name: 'Features' });
  await expect(link).toBeHidden();
  await page.getByRole('button', { name: 'Menu' }).click();
  await link.click();
  await expect(link).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Reads like a pull request' })).toBeInViewport({ ratio: 1 });
});

test('the text about agents is below its heading, also in a wide window', async ({ page, site }) => {
  for (const width of [390, 1024, 1440, 1920, 2560]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(site);
    const [heading, text] = await Promise.all(['h2', 'p'].map((part) => page.locator(`.agent-head ${part}`).boundingBox()));
    expect(text.y, `${width} px`).toBeGreaterThan(heading.y + heading.height);
    expect(text.x, `${width} px`).toBe(heading.x);
  }
});

test('the agent instructions can be copied', async ({ page, site, browserName }) => {
  test.skip(browserName !== 'chromium', 'only here can a test read the clipboard');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(site);
  await page.locator('#agent .copy').click();
  await expect(page.locator('#agent .copy')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^When a change is ready for review, run `difficode --detach`/);
});

test('with reduced motion the recording waits for a click', async ({ page, site, browserName }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(site);
  await expect(page.locator('.screen')).toBeInViewport({ ratio: 0.9 });
  await page.waitForTimeout(700);
  expect(await video(page).evaluate((v) => v.paused)).toBe(true);
  expect(await time(page)).toBe(0);
  if (notSafari(browserName) || !(await decodes(page))) return;
  await page.getByRole('button', { name: 'Play the recording' }).click();
  await expect.poll(() => time(page)).toBeGreaterThan(6.9);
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

for (const [width, height] of [[320, 640], [390, 844], [768, 1024], [1024, 768], [1440, 900]]) {
  test(`every part has its own screen at ${width} by ${height}`, async ({ page, site }) => {
    await page.setViewportSize({ width, height });
    await page.goto(site);
    await page.evaluate(() => document.fonts.ready);
    const size = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      room: innerHeight - document.querySelector('.bar').offsetHeight,
      parts: [...document.querySelectorAll('main > section')].map((s) => Math.round(s.getBoundingClientRect().height)),
      command: document.querySelector('.hero .command').getBoundingClientRect().bottom,
    }));
    expect(size.wide).toBeLessThanOrEqual(0);
    for (const part of size.parts) expect(part).toBeGreaterThanOrEqual(size.room);
    expect(size.command, 'the install command is on the first screen').toBeLessThanOrEqual(height);
    if (width >= 390) expect(size.parts[0], 'the first part fits the screen').toBe(size.room);
  });
}

for (const colorScheme of ['light', 'dark']) {
  test(`the ${colorScheme} page passes the accessibility rules`, async ({ page, site }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto(site);
    const { violations } = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`))).toEqual([]);
  });
}

test('the menu closes when a phone is turned, and buttons that need JavaScript are not shown without it', async ({ page, site, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(site);
  await page.locator('.menu-button').click();
  await expect(page.locator('#menu')).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => page.evaluate(() => document.getElementById('menu').matches(':popover-open'))).toBe(false);

  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(site);
  await expect(plain.locator('.copy')).toHaveCount(3);
  for (const copy of await plain.locator('.copy').all()) await expect(copy).toBeHidden();
  await expect(plain.locator('#install-command')).toBeVisible();
  await plain.close();
});
