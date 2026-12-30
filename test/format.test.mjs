// docs/format.md is a promise. These tests hold the code to it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { EXIT } from '../src/cli.mjs';
import { buildResult, FORMAT_VERSION, normalizeReview, threadsFromNotes } from '../src/review.mjs';

const doc = await readFile(new URL('../docs/format.md', import.meta.url), 'utf8');
const [example, notes] = [...doc.matchAll(/```json\n([^]*?)```/g)].map((m) => JSON.parse(m[1]));
const model = {
  repo: 'shop',
  branch: 'main',
  compare: { from: 'HEAD', to: 'working tree' },
  additions: 3,
  deletions: 1,
  files: [{ path: 'src/app.js' }, { path: 'src/new.js' }],
};

test('the review in the documentation is exactly what difficode prints', () => {
  const sent = {
    verdict: 'changes',
    summary: 'Name the rate.\n',
    viewed: ['src/app.js'],
    threads: [
      {
        id: 't1',
        path: 'src/app.js',
        start: { side: 'new', line: 30 },
        end: { side: 'new', line: 31 },
        quote: [
          { t: 'ctx', s: 'const total = sum(items);' },
          { t: 'del', s: 'const tax = 0;' },
          { t: 'add', s: 'const tax = total * 0.2;' },
        ],
        comments: [
          { id: 'c1', author: 'you', body: 'What is 0.2?', at: Date.UTC(2026, 11, 30, 10), sent: true },
          { id: 'c2', author: 'agent', body: 'The tax rate.', at: 0 },
        ],
      },
    ],
  };
  const result = buildResult(normalizeReview(sent, model), model);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), example);
  assert.equal(FORMAT_VERSION, 1, 'raise it only for a change that breaks readers, and say so in the changelog');
});

test('every field and exit code is explained', () => {
  const [thread] = example.threads;
  const names = [...Object.keys(example), ...Object.keys(thread), ...Object.keys(thread.comments[0]), ...Object.keys(thread.quote[0]), ...notes.flatMap(Object.keys)];
  for (const name of new Set(names)) assert.ok(doc.replace(/```json[^]*?```/g, '').includes(name) || ['repo', 'branch', 'id', 'text'].includes(name), `${name} is not explained`);
  const codes = [...doc.matchAll(/^\| (\d+) \|/gm)].map((m) => Number(m[1]));
  assert.deepEqual(codes, Object.values(EXIT));
});

test('the notes in the documentation work as they are', () => {
  const { threads, replies, skipped } = threadsFromNotes(notes, model);
  assert.deepEqual(skipped, []);
  assert.deepEqual(threads.map((t) => [t.path, t.start?.line, t.end?.line]), [['src/app.js', 30, 31], [null, undefined, undefined]]);
  assert.deepEqual(replies.map((r) => r.thread), ['t1']);
});

test('a time no clock can show does not break the review', () => {
  const thread = (at) => ({ id: 't1', comments: [{ id: 'c1', author: 'you', body: 'x', at }] });
  for (const at of [-5, 1e300, 'soon']) assert.equal(buildResult(normalizeReview({ threads: [thread(at)] }, model), model).threads[0].comments[0].at, null);
});
