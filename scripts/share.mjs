// Draws the two pictures shown when a link is shared: `npm run share`.
//
// site/share.png is for the landing page and the demo. docs/social-preview.png is for GitHub, which has no API for it:
// upload it in the settings of the repository, under General, Social preview.
import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const at = (name) => new URL(`../${name}`, import.meta.url);
const font = async (name) => `url(data:font/woff2;base64,${(await readFile(at(`site/fonts/${name}-latin-wght-normal.woff2`))).toString('base64')})`;
const mark = await readFile(at('site/mark.svg'), 'utf8');

const html = `<!DOCTYPE html>
<meta charset="utf-8">
<style>
  @font-face { font-family: sans; src: ${await font('google-sans-flex')}; font-weight: 1 1000; }
  @font-face { font-family: mono; src: ${await font('jetbrains-mono')}; font-weight: 100 800; }
  * { box-sizing: border-box; margin: 0; }
  body { display: grid; place-items: center; width: 100vw; height: 100vh; overflow: hidden; background: #ffd633; color: #1f1a00; font-family: sans; font-variant-ligatures: none; }
  main { position: relative; width: 1200px; height: 630px; }
  .words { position: absolute; top: 58px; bottom: 58px; left: 64px; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-start; }
  .brand { display: flex; align-items: center; gap: 18px; font-size: 44px; font-weight: 650; letter-spacing: -0.015em; }
  .brand svg { width: 64px; height: 64px; }
  h1 { font-size: 76px; line-height: 1.04; font-weight: 620; letter-spacing: -0.03em; }
  .command { padding: 16px 28px; border-radius: 99px; background: #171a16; color: #fcfdfb; font: 500 30px mono; }
  /* Both sheets run off the right edge of the picture, whichever its width. */
  .sheet { position: absolute; left: 618px; right: -80px; border-radius: 20px; box-shadow: 0 24px 60px rgb(90 66 0 / 24%); }
  .diff { top: 48px; padding: 0 0 26px; background: #fcfdfb; color: #171a16; }
  .file { padding: 22px 30px 18px; font-size: 27px; font-weight: 750; }
  .row { display: grid; grid-template-columns: 70px 1fr; align-items: center; height: 48px; font: 23px mono; font-variant-ligatures: none; white-space: pre; }
  .row i { align-self: stretch; display: grid; place-items: center; margin-right: 18px; font-style: normal; color: #5a6257; }
  .del { background: #fce8e8; } .del i { background: #f8d4d2; }
  .add { background: #e3f5e5; } .add i { background: #cfecd3; }
  .add.picked i { background: #ffd633; color: #1f1a00; }
  .thread { margin: 22px 0 0 70px; padding-left: 22px; border-left: 6px solid #ffd633; font-size: 29px; line-height: 1.34; }
  .thread b { display: block; font-weight: 750; }
  .agent { top: 448px; padding: 26px 30px; background: #171a16; color: #e8ebe3; font: 22px/1.9 mono; white-space: pre; }
  .agent p:first-child { color: #a2aa9d; }
  .agent b { color: #ffd633; font-weight: 700; }
</style>
<main>
  <div class="words">
    <div class="brand">${mark}<span>difficode</span></div>
    <h1>Review your<br>coding agent's<br>changes in<br>the browser.</h1>
    <p class="command">npx difficode</p>
  </div>
  <div class="sheet diff">
    <p class="file">BacklogEntry.kt</p>
    <div class="row del"><i>9</i>fun fromKey(key: String) = BACKLOG</div>
    <div class="row add picked"><i>10</i>fun fromKey(key: String): Status =</div>
    <div class="row add"><i>11</i>  entries.first { it.key == key }</div>
    <div class="thread"><b>You</b>Fall back to BACKLOG. One bad<br>row should not break the list.</div>
  </div>
  <div class="sheet agent"><p>$ difficode wait</p><p><b># Code review: changes requested</b></p></div>
</main>`;

const pictures = [
  { file: 'site/share.png', width: 1200, height: 630 },
  { file: 'docs/social-preview.png', width: 1280, height: 640 },
];

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const { file, width, height } of pictures) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: fileURLToPath(at(file)) });
    await page.close();
    console.log(`${file} ${width}×${height}`);
  }
} finally {
  await browser.close();
}
