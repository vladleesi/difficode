// Builds a static demo of the review page: the real UI files plus sample data in place of the server.
// Usage: node scripts/build-demo.mjs <repository with changes> <output directory>
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect } from '../src/git.mjs';
import { threadsFromNotes } from '../src/review.mjs';

const [repo, outDir] = process.argv.slice(2);
if (!repo || !outDir) {
  console.error('usage: node scripts/build-demo.mjs <repository with changes> <output directory>');
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.join(here, '..', 'ui');

const { model, readNewSide } = await collect(repo);
const notes = [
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
const files = {};
for (const file of model.files) {
  const lines = await readNewSide(file.path);
  if (lines) files[file.path] = lines;
}
const data = {
  id: 'demo',
  undoSeconds: 10,
  model: { ...model, repo: 'backlog-app' },
  agentSummary:
    'Replaced the string statuses with a `Status` enum and added "dropped". Finishing a game now records the time. Two inline notes mark the decisions I was unsure about.',
  draft: { verdict: null, summary: '', viewed: [], threads: threadsFromNotes(notes, model).threads },
  phase: 'open',
  error: '',
};

await mkdir(outDir, { recursive: true });
await cp(uiDir, outDir, { recursive: true });

const demo = `// Stands in for the difficode server on the demo page. Sample data only; nothing is sent anywhere.
window.DifficodeDemo = (function () {
  'use strict';
  const DATA = ${JSON.stringify(data)};
  const FILES = ${JSON.stringify(files)};
  const LABEL = { approve: 'approved', changes: 'changes requested', comment: 'comments only' };
  let phase = 'open';
  let sendAt = 0;
  let markdown = '';
  const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 40));
  function state() {
    if (phase === 'submitted' && Date.now() >= sendAt) phase = 'sent';
    return { phase, error: '', msLeft: Math.max(0, sendAt - Date.now()), markdown };
  }
  function toMarkdown(review) {
    const out = ['# Code review: ' + LABEL[review.verdict], ''];
    if (review.summary.trim()) out.push(review.summary.trim(), '');
    for (const t of review.threads) {
      if (!t.comments.some((c) => c.author === 'you')) continue;
      out.push('### ' + (t.path || 'General') + (t.end ? ' line ' + t.end.line : ''), '');
      for (const c of t.comments) out.push('- **' + (c.author === 'agent' ? 'Agent' : 'Reviewer') + ':** ' + c.body);
      out.push('');
    }
    return out.join('\\n');
  }
  document.addEventListener('DOMContentLoaded', function () {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = 'Demo with sample data';
    document.querySelector('.brand').after(tag);
  });
  return {
    demo: true,
    load: () => later(DATA),
    file: (path) => (FILES[path] ? later({ lines: FILES[path] }) : Promise.reject(new Error('No text for this file in the demo.'))),
    saveDraft: () => later({ ok: true }),
    submit(review) {
      phase = 'submitted';
      sendAt = Date.now() + DATA.undoSeconds * 1000;
      markdown = toMarkdown(review);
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
})();
`;
await writeFile(path.join(outDir, 'demo.js'), demo);

let html = await readFile(path.join(uiDir, 'index.html'), 'utf8');
html = html
  .replace('<!doctype html>', '<!DOCTYPE html>')
  .replace(
    '<title>difficode</title>',
    '<title>difficode demo</title>\n    <meta name="claude:search" content="Interactive demo of difficode, a local code review page for changes made by a coding agent. Browse a sample diff, mark files as viewed, comment on lines, reply to the agent\'s notes and submit the review with an undo window. Full-screen layout with a file tree, light and dark themes.">',
  )
  .replace('<script src="app.js" defer></script>', '<script src="demo.js" defer></script>\n    <script src="app.js" defer></script>');
await writeFile(path.join(outDir, 'index.html'), html);
console.log(`demo written to ${outDir} (${model.files.length} files in the sample diff)`);
