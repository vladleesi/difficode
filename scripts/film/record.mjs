// Records the review shown in the README and on the landing page: `npm run film`.
//
// The review page and everything difficode prints come from the code in this repository. What Claude Code says and
// changes comes from a real session, kept in session.json. The waiting is cut out.
// Needs Chrome, ffmpeg with libx264 and libsvtav1, and img2webp and cwebp from libwebp.
import { chromium } from '@playwright/test';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const FPS = 60;
const root = fileURLToPath(new URL('../../', import.meta.url));
const bin = path.join(root, 'bin', 'difficode.mjs');
const session = JSON.parse(await readFile(new URL('session.json', import.meta.url), 'utf8'));
const tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-film-'));
const repo = path.join(tmp, 'backlog-app');
const run = promisify(execFile);

const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const seconds = (frames) => frames.reduce((sum, [, count]) => sum + count, 0) / FPS;
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** The film shows the default port, whichever one was free. */
const shown = (text) => text.replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:7433');

async function writeFiles(files) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(repo, name)), { recursive: true });
    await writeFile(path.join(repo, name), text);
  }
}

/** Reviews the change in the real page. Returns one step per picture, with the pointer and how many frames it stays. */
async function review(browser, link) {
  const page = await browser.newPage({ viewport: { width: 1140, height: 664 }, colorScheme: 'light' });
  page.setDefaultTimeout(6000);
  const steps = [];
  let x = 560;
  let y = 330;
  const shot = async (count = 1) => {
    const png = await page.screenshot();
    const file = path.join(tmp, `page-${createHash('sha256').update(png).digest('hex').slice(0, 16)}.png`);
    await writeFile(file, png);
    steps.push({ file, x, y, count });
  };
  const glide = async (toX, toY) => {
    const [fromX, fromY] = [x, y];
    const count = Math.max(14, Math.min(38, Math.round(Math.hypot(toX - x, toY - y) / 16)));
    for (let i = 1; i <= count; i++) {
      x = fromX + (toX - fromX) * ease(i / count);
      y = fromY + (toY - fromY) * ease(i / count);
      await page.mouse.move(x, y);
      await shot();
    }
  };
  const press = async (target) => {
    const box = await target.boundingBox();
    await glide(box.x + box.width / 2, box.y + box.height / 2);
    await shot(6);
    await page.mouse.down();
    await page.mouse.up();
  };
  const click = async (target, count = 24) => {
    await press(target);
    await page.waitForTimeout(160);
    await shot(count);
  };
  const type = async (text) => {
    for (const char of text) {
      await page.keyboard.type(char);
      await shot(char === ' ' ? 3 : 2);
    }
    await shot(22);
  };

  await page.goto(link);
  await page.waitForSelector('table.diff');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await shot(60);

  const first = page.locator('.file').first();
  await click(first.locator('td.num.add').getByRole('button', { name: 'Comment on line 3', exact: true }));
  await type('Move this to Status.kt.');
  await click(page.getByRole('button', { name: 'Add comment' }), 40);
  await click(first.locator('.reply').last());
  await type('Fall back to BACKLOG. One bad row should not break the list.');
  await click(first.getByRole('button', { name: 'Reply', exact: true }).last(), 50);
  await page.evaluate(() => document.activeElement.blur());

  const scroller = await page.evaluateHandle(() => {
    let el = document.querySelector('table.diff');
    while (el.scrollHeight <= el.clientHeight + 4 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
    return el;
  });
  const total = Object.keys(session.change).length;
  for (let i = 0; i < total; i++) {
    const viewed = page.locator('.file').nth(i).getByText('Viewed', { exact: true });
    const box = await viewed.boundingBox();
    if (box.y > 520 || box.y < 60) {
      const [from, max] = await scroller.evaluate((el) => [el.scrollTop, el.scrollHeight - el.clientHeight]);
      const to = Math.max(0, Math.min(max, from + box.y - 130));
      for (let k = 1; k <= 24; k++) {
        await scroller.evaluate((el, top) => (el.scrollTop = top), from + (to - from) * ease(k / 24));
        await shot();
      }
      await shot(20);
    }
    await click(viewed, 20);
  }
  await page.getByText(`${total} of ${total} viewed`).first().waitFor();

  await click(page.locator('#finish'), 30);
  await page.locator('#summary').focus();
  await type('Nice. Two small things.');
  await click(page.getByRole('button', { name: 'Submit review' }), 50);
  await press(page.getByRole('button', { name: 'Send now and close tab' }));
  return steps;
}

/** The stage: a terminal, and a browser window that comes and goes in front of it. */
async function openStage(browser, scene) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
  await page.goto(new URL('stage.html', import.meta.url).href);
  await page.evaluate(() => Promise.all(['700 15px JB', '15px JB', '13px GS'].map((font) => document.fonts.load(font))));
  const frames = [];
  const at = { x: 860, y: 590 };
  /** Moves the pointer and scrolls the terminal a little further. Says whether it still has to scroll. */
  const step = () =>
    page.evaluate(({ x, y }) => {
      document.getElementById('cur').style.transform = `translate(${x}px,${y}px)`;
      const out = document.getElementById('out');
      const rest = () => out.scrollHeight - out.clientHeight - out.scrollTop;
      if (rest() > 0) out.scrollTop += Math.max(1, Math.ceil(rest() * 0.3));
      return rest() > 0;
    }, at);
  const frame = async (count = 1) => {
    const file = path.join(tmp, `scene-${scene}-${String(frames.length).padStart(4, '0')}.png`);
    await page.screenshot({ path: file });
    frames.push([file, count]);
  };
  const hold = async (count) => {
    for (; count > 1 && (await step()); count--) await frame();
    await step();
    await frame(Math.max(1, count));
  };
  const glide = async (toX, toY) => {
    const { x, y } = at;
    for (let i = 1; i <= 36; i++) {
      at.x = x + (toX - x) * ease(i / 36);
      at.y = y + (toY - y) * ease(i / 36);
      await step();
      await frame();
    }
  };
  const add = (kind, html = '') =>
    page.evaluate(([kind, html]) => {
      const block = document.createElement('div');
      block.className = `b ${kind}`;
      block.innerHTML = html;
      document.getElementById('out').append(block);
    }, [kind, html]);
  const append = (html) => page.evaluate((html) => document.getElementById('out').lastElementChild.insertAdjacentHTML('beforeend', html), html);
  const tool = async (name, arg) => {
    await add('tool', `<b>${name}</b>(${escape(arg)})`);
    await hold(14);
  };
  const rows = async (lines, count = 2) => {
    for (const [i, [text, kind = '']] of lines.entries()) {
      await append(`<span class="r ${i ? '' : 'first'}"><span class="${kind}" style="display:block">${escape(text) || ' '}</span></span>`);
      await hold(count);
    }
  };
  const say = async (text) => {
    await add('');
    for (const part of text.split(/(`[^`]+`|http:\S+)/).filter(Boolean)) {
      const code = part.startsWith('`');
      await append(`<span class="${code ? 'code' : part.startsWith('http:') ? 'l' : ''}"></span>`);
      for (const piece of (code ? part.slice(1, -1) : part).match(/[^]{1,3}/g)) {
        await page.evaluate((piece) => (document.getElementById('out').lastElementChild.lastElementChild.textContent += piece), piece);
        await hold(1);
      }
    }
  };
  const show = (file) =>
    page.evaluate(async (src) => {
      const img = document.getElementById('shot');
      if (img.src === src) return;
      img.src = src;
      await img.decode();
    }, pathToFileURL(file).href);
  const web = (part) =>
    page.evaluate((part) => {
      const { style } = document.getElementById('web');
      style.opacity = Math.min(1, part * 1.6);
      style.transform = `scale(${0.9 + 0.1 * part})`;
    }, part);
  return { page, frames, at, step, frame, hold, glide, add, tool, rows, say, show, web };
}

/** Claude Code opens the review and gives the link. */
async function reportScene(stage, opened) {
  const { hold, tool, rows, say } = stage;
  await tool('Bash', 'difficode --detach --notes .notes.json');
  await rows(opened.output.split('\n').map((line) => [line]));
  await hold(26);
  await tool('Bash', 'difficode wait');
  await rows([['Running in the background']]);
  await hold(30);
  await say(session.report.replace('{link}', opened.link));
}

const inWindow = ({ x, y }) => ({ x: x + 30, y: y + 62 });

const scenes = {
  async terminal(stage, { opened, steps }) {
    const { page, hold, glide, show, web, step, frame } = stage;
    await hold(24);
    await reportScene(stage, opened);
    await hold(70);
    const link = await page.locator('#out .l').last().boundingBox();
    await glide(link.x + 230, link.y + link.height / 2);
    await hold(16);
    await show(steps[0].file);
    for (let i = 1; i <= 16; i++) {
      await web(1 - (1 - i / 16) ** 3);
      await step();
      await frame();
    }
    const { x, y } = inWindow(steps[0]);
    await glide(x, y);
  },

  async browser(stage, { steps }) {
    await stage.web(1);
    for (const one of steps) {
      await stage.show(one.file);
      Object.assign(stage.at, inWindow(one));
      await stage.step();
      await stage.frame(one.count);
    }
  },

  async fix(stage, { opened, steps, markdown }) {
    const { page, frames, at, hold, glide, add, tool, rows, say, show, web, step, frame } = stage;
    // The terminal as the first scene left it. Those frames are not part of this scene.
    await reportScene({ ...stage, hold: async () => {} }, opened);
    frames.length = 0;
    await page.evaluate(() => (document.getElementById('out').scrollTop = 1e6));
    Object.assign(at, inWindow(steps.at(-1)));
    await show(steps.at(-1).file);
    for (let i = 1; i <= 14; i++) {
      await web((1 - i / 14) ** 2);
      await step();
      await frame();
    }
    await glide(1080, 640);
    await add('tool', escape(session.finished));
    await hold(40);
    await tool('Read', session.reviewFile);
    const kindOf = (line) => (line.startsWith('#') ? 'h' : line.startsWith('+') ? 'add' : line.startsWith('```') ? '' : 't');
    await rows(markdown.trimEnd().split('\n').map((line) => [line, kindOf(line)]), 3);
    await hold(210);
    for (const fix of session.fixes) {
      await tool(fix.tool, fix.path);
      await rows(fix.lines.map((line) => [line, { '+': 'add', '-': 'del' }[line[0]]]));
      await hold(60);
    }
    await say(session.final);
    await hold(230);
  },
};

/** Writes the three formats and the poster, and the times the landing page names. */
async function encode([terminal, web, fix]) {
  const frames = [...terminal, ...web, ...fix];
  // The browser window fades in and out. Only these frames are large without losses.
  const fading = new Set([...terminal.slice(-52, -36), ...fix.slice(0, 14)]);
  let done = 0;
  const webp = frames.flatMap((one) => {
    const from = Math.round((done * 1000) / FPS);
    done += one[1];
    const quality = fading.has(one) ? ['-lossy', '-m', '4', '-q', '62'] : ['-lossless', '-m', '4', '-q', '75'];
    return [...quality, '-d', String(Math.round((done * 1000) / FPS) - from), one[0]];
  });
  const list = path.join(tmp, 'frames.txt');
  const entries = frames.map(([file, count]) => `file '${file}'\nduration ${(count / FPS).toFixed(6)}`);
  await writeFile(list, `${entries.join('\n')}\nfile '${frames.at(-1)[0]}'\n`);
  const total = seconds(frames);
  const input = ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-t', total.toFixed(3), '-vf', `fps=${FPS},format=yuv420p`, '-an'];
  const site = (name) => path.join(root, 'site', name);
  await Promise.all([
    run('img2webp', ['-loop', '0', '-kmin', '0', '-kmax', '0', ...webp, '-o', path.join(root, 'docs', 'review.webp')]),
    run('ffmpeg', [...input, '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-tune', 'animation', '-movflags', '+faststart', site('review.mp4')]),
    run('ffmpeg', [...input, '-c:v', 'libsvtav1', '-preset', '6', '-crf', '34', '-g', '300', site('review.webm')], { env: { ...process.env, SVT_LOG: '0' } }),
    run('cwebp', ['-quiet', '-q', '82', web[0][0], '-o', site('poster.webp')]),
  ]);

  // The landing page starts on the review page, like the poster.
  const start = Math.round(seconds(terminal) * 10) / 10;
  const html = await readFile(site('index.html'), 'utf8');
  await writeFile(
    site('index.html'),
    html
      .replace(/(src="review\.\w+#t=)[\d.]+/g, `$1${start}`)
      .replace(/("duration": "PT)\d+S/, `$1${Math.round(total)}S`)
      .replace(/("uploadDate": ")[\d-]+/, `$1${new Date().toISOString().slice(0, 10)}`),
  );
  console.log(`${total.toFixed(1)} s, the review page from ${start} s`);
}

let browser;
try {
  await writeFiles(session.base);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'Backlog with string statuses');
  await writeFiles({ ...session.change, '.notes.json': JSON.stringify(session.notes) });

  // The shell joins both outputs, so that the lines keep the order a terminal shows.
  const open = ['-c', '"$0" "$@" 2>&1', process.execPath, bin, '--detach', '--notes', '.notes.json', '--port', '0'];
  const output = (await run('/bin/sh', open, { cwd: repo })).stdout.trim();
  const link = /http:\S+/.exec(output)[0];
  const opened = { output: shown(output), link: shown(link) };
  const waiting = spawn(process.execPath, [bin, 'wait'], { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'] });
  let markdown = '';
  waiting.stdout.setEncoding('utf8').on('data', (text) => (markdown += text));
  const sent = new Promise((resolve) => waiting.on('close', resolve));

  browser = await chromium.launch({ channel: 'chrome' });
  const steps = await review(browser, link);
  const code = await sent;
  if (code !== 0) throw new Error(`difficode wait ended with ${code}`);

  const film = await Promise.all(
    Object.entries(scenes).map(async ([name, play]) => {
      const stage = await openStage(browser, name);
      await play(stage, { opened, steps, markdown });
      return stage.frames;
    }),
  );
  await encode(film);
} finally {
  await browser?.close();
  await run(process.execPath, [bin, 'stop'], { cwd: repo }).catch(() => {});
  await rm(tmp, { recursive: true, force: true });
}
