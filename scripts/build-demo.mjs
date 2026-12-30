// Builds the playground: the real review page with a sample change in place of the server. It is one more folder of
// the website, made for each deployment and not kept in git. Usage: node scripts/build-demo.mjs <output directory>
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect } from '../src/git.mjs';
import { threadsFromNotes } from '../src/review.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const URL_OF_DEMO = 'https://vladleesi.dev/difficode/demo/';
const TITLE = 'Try difficode: review a sample change in your browser';
const DESCRIPTION =
  "Try the difficode review page without installing it. Comment on a sample change, answer the agent's notes, and see the review that a coding agent would get.";

const NOTES = [
  {
    path: 'app/src/main/kotlin/backlog/BacklogRepository.kt',
    line: 23,
    endLine: 27,
    body: '`finishedAt` is cleared when a game leaves Done. Say if you would rather keep the first finish time.',
  },
  {
    path: 'app/src/main/kotlin/backlog/Status.kt',
    line: 12,
    body: 'Unknown keys fall back to Backlog, so rows written by older builds keep loading.',
  },
];
const SUMMARY =
  'Replaced the string statuses with a `Status` enum and added "dropped". Finishing a game now records the time. Two inline notes mark the decisions I was unsure about.';

/** On Windows, `bash` alone can be the one of WSL, so this takes the one that comes with git. */
function bash() {
  if (process.platform !== 'win32') return 'bash';
  return path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..', 'bin', 'bash.exe');
}

/** The part of the server that the page talks to. It runs in the browser, next to the code that writes the review. */
const STAND_IN = `import { buildResult, formatMarkdown, normalizeReview, overLimit } from './review.mjs';

let phase = 'open';
let sendAt = 0;
let markdown = '';
const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 40));
function state() {
  if (phase === 'submitted' && Date.now() >= sendAt) phase = 'sent';
  return { phase, error: '', msLeft: Math.max(0, sendAt - Date.now()), markdown };
}
window.DifficodeDemo = {
  demo: true,
  load: () => later(DATA),
  file: (path) => (FILES[path] ? later({ lines: FILES[path] }) : Promise.reject(new Error('No text for this file in the demo.'))),
  saveDraft: () => later({ ok: true }),
  submit(review) {
    const tooLong = overLimit(review);
    if (tooLong) return Promise.reject(new Error(tooLong));
    phase = 'submitted';
    sendAt = Date.now() + DATA.undoSeconds * 1000;
    markdown = formatMarkdown(buildResult(normalizeReview(review, DATA.model), DATA.model));
    return later(state());
  },
  undo() {
    if (state().phase !== 'submitted') return Promise.reject(new Error('Already sent.'));
    phase = 'open';
    return later(state());
  },
  send() {
    if (phase === 'submitted') phase = 'sent';
    return later(state());
  },
  state: () => later(state()),
};

const home = document.createElement('a');
home.className = 'tag';
home.href = '../';
home.append('Demo', Object.assign(document.createElement('span'), { textContent: ': get difficode' }));
home.setAttribute('aria-label', 'Demo: get difficode');
document.querySelector('.brand').after(home);
`;

/** Replaces text that has to be there, so that a change in the page cannot break the demo without a word. */
function swap(source, from, to) {
  if (!source.includes(from)) throw new Error(`the demo expects ${from}`);
  return source.replace(from, () => to);
}

export async function buildDemo(outDir) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-demo-'));
  try {
    // A relative path, because bash on Windows writes absolute ones in another way.
    execFileSync(bash(), [path.join(ROOT, 'scripts', 'sample-repo.sh').replaceAll('\\', '/'), 'backlog-app'], { cwd: tmp, stdio: ['ignore', 'ignore', 'inherit'] });
    const { model, readNewSide } = await collect(path.join(tmp, 'backlog-app'));
    const files = {};
    for (const file of model.files) {
      const lines = await readNewSide(file.path);
      if (lines) files[file.path] = lines;
    }
    const { threads, skipped } = threadsFromNotes(NOTES, model);
    if (skipped.length) throw new Error(`the sample has changed: ${skipped.join('; ')}`);
    const draft = { verdict: null, summary: '', viewed: [], threads };
    const data = { id: 'demo', undoSeconds: 10, model, agentSummary: SUMMARY, draft, phase: 'open', error: '' };

    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    await cp(path.join(ROOT, 'ui'), outDir, { recursive: true });
    await writeFile(path.join(outDir, 'demo.js'), `${STAND_IN}\nconst DATA = ${JSON.stringify(data)};\nconst FILES = ${JSON.stringify(files)};\n`);
    // Only the notes of an agent need a hash, and they are already in the data.
    const review = await readFile(path.join(ROOT, 'src', 'review.mjs'), 'utf8');
    await writeFile(path.join(outDir, 'review.mjs'), swap(review, "import { createHash } from 'node:crypto';\n", ''));

    const head = `<title>${TITLE}</title>
    <meta name="description" content="${DESCRIPTION}">
    <link rel="canonical" href="${URL_OF_DEMO}">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="difficode">
    <meta property="og:url" content="${URL_OF_DEMO}">
    <meta property="og:title" content="${TITLE}">
    <meta property="og:description" content="${DESCRIPTION}">
    <meta property="og:image" content="https://vladleesi.dev/difficode/share.png">
    <meta name="twitter:card" content="summary_large_image">
    <style>@media (max-width: 760px) { a.tag span { display: none; } } @media (max-width: 359px) { .top a.tag { display: none; } }</style>`;
    const app = '<script src="app.js" defer></script>';
    const page = await readFile(path.join(ROOT, 'ui', 'index.html'), 'utf8');
    await writeFile(path.join(outDir, 'index.html'), swap(swap(page, '<title>difficode</title>', head), app, `<script src="demo.js" type="module"></script>\n    ${app}`));
    return model.files.length;
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 10 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error('usage: node scripts/build-demo.mjs <output directory>');
    process.exit(2);
  }
  console.log(`demo with ${await buildDemo(process.argv[2])} files written to ${process.argv[2]}`);
}
