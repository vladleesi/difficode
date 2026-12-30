// Nothing on either page may move once it is shown: not when the typefaces arrive, not on a refresh.
import { serveSite } from '../scripts/serve-site.mjs';
import { expect, test } from './fixture.mjs';

/** Loads the page again with the typefaces held back for a while, and says what moved once they were there. */
async function movesWithFonts(page, selectors, wait) {
  await page.route(/\.woff2$/, async (route) => {
    await new Promise((go) => setTimeout(go, wait));
    await route.continue();
  });
  const fonts = Promise.all(['google-sans', 'jetbrains'].map((name) => page.waitForResponse((res) => res.url().includes(`${name}`) && res.url().includes('latin-wght'))));
  await page.reload({ waitUntil: 'commit' });
  await expect(page.locator(selectors[0])).toBeVisible();
  const boxes = () =>
    page.evaluate((list) => list.map((s) => document.querySelector(s).getBoundingClientRect()).map(({ x, y, width, height }) => ({ x, y, width, height })), selectors);
  const before = await boxes();
  await fonts;
  await page.waitForTimeout(400);
  const after = await boxes();
  return selectors.flatMap((name, i) => Object.keys(before[i]).filter((k) => Math.abs(before[i][k] - after[i][k]) > 0.5).map((k) => `${name} ${k}: ${before[i][k]} to ${after[i][k]}`));
}

/** What the browser itself counted as moved since the page was opened. Only Chromium and Firefox can say. */
const watchShifts = () => {
  window.shifts = [];
  if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.shifts.push(...e.sources.map((s) => s.node?.id || s.node?.className || s.node?.nodeName));
  }).observe({ type: 'layout-shift', buffered: true });
};

test('the review page stays still when the typefaces arrive', async ({ page, review }) => {
  void review;
  expect(await movesWithFonts(page, ['#finish', '#where .compare', '.seg', '#tab-comments', '.leaf .name', '.file-head .stat', 'td.code', '.thread', '.file:last-child'], 150)).toEqual([]);
});

test('the review page stays still on a refresh', async ({ page, review }) => {
  void review;
  await page.addInitScript(watchShifts);
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await expect(page.locator('.file')).toHaveCount(2);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.shifts)).toEqual([]);
  }
});

test('the review page stays still when the diff takes long to load', async ({ page, review }) => {
  await page.addInitScript(watchShifts);
  await page.route('**/api/review', async (route) => {
    await new Promise((go) => setTimeout(go, 1000));
    await route.continue();
  });
  const reload = async () => {
    await page.reload({ waitUntil: 'commit' });
    await expect(page.getByRole('heading', { name: 'Loading the diff' }), 'a slow start is shown').toBeVisible();
    await expect(page.locator('.file')).toHaveCount(2);
    for (const part of ['#tab-comments', '#finish']) await expect(page.locator(part)).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.shifts)).toEqual([]);
  };
  await reload();

  // With a thread from the last review there is more to show: its count, and what changed since.
  await page.getByRole('button', { name: 'Comment on line 31', exact: true }).last().click();
  await page.locator('.composer textarea').fill('Name the rate.');
  await page.getByRole('button', { name: 'Add comment' }).click();
  await page.locator('#finish').click();
  await page.getByRole('button', { name: 'Submit review' }).click();
  await page.getByRole('button', { name: 'Send now and close tab' }).click();
  await review.nextRound({ 30: 'const total = 1;' }, []);
  await expect(page.locator('#finish-count')).toBeVisible();
  await reload();
});

test('the landing page stays still when the typefaces arrive, and on a refresh', async ({ page }) => {
  const server = await serveSite();
  try {
    await page.addInitScript(watchShifts);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.reload();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.shifts)).toEqual([]);
    expect(await movesWithFonts(page, ['h1', '.lead', 'nav a:last-child', '#install-command', '.player', '#agent-text', 'footer'], 1000)).toEqual([]);
    // Without a delay the page gets its own typefaces, not the system's.
    await page.unroute(/\.woff2$/);
    await page.reload();
    const width = () => page.locator('h1').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    });
    const shown = await width();
    await page.addStyleTag({ content: 'h1 { font-family: "Google Sans Flex" !important }' });
    expect(await width()).toBe(shown);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the recording takes the same space before and after the script has run', async ({ browser }) => {
  const server = await serveSite();
  const box = async (viewport, javaScriptEnabled) => {
    const context = await browser.newContext({ viewport, javaScriptEnabled });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await expect(page.locator('#play')).toBeVisible({ visible: javaScriptEnabled });
    const boxes = [await page.locator('.player').boundingBox(), await page.locator('.screen').boundingBox()];
    await context.close();
    return boxes;
  };
  try {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
      expect(await box(viewport, true), `${viewport.width} wide`).toEqual(await box(viewport, false));
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('code in the introduction does not make its line taller, whichever typeface it gets', async ({ page }) => {
  const server = await serveSite();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(/\.woff2$/, (route) => route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    for (const mono of ['monospace', 'serif', 'Courier New', 'Verdana']) {
      const extra = await page.evaluate((name) => {
        document.documentElement.style.setProperty('--mono', name);
        const lead = document.querySelector('.lead');
        const line = parseFloat(getComputedStyle(lead).lineHeight);
        const { height } = lead.getBoundingClientRect();
        return Math.abs(height - Math.round(height / line) * line);
      }, mono);
      expect(extra, mono).toBeLessThan(0.1);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
