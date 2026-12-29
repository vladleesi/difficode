import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildResult, formatMarkdown, normalizeReview, threadsFromNotes } from '../src/review.mjs';
import { reconcileDraft } from '../src/server.mjs';

const model = {
  repo: 'demo',
  branch: 'main',
  compare: { from: 'HEAD', to: 'working tree' },
  additions: 3,
  deletions: 1,
  files: [
    { path: 'a.kt', hash: 'h-a' },
    { path: 'b.kt', hash: 'h-b' },
  ],
};
const comment = (body, author = 'you') => ({ id: `c-${body.length}-${author}`, author, body, at: 1 });
const thread = (id, extra = {}) => ({
  id,
  path: 'a.kt',
  start: { side: 'new', line: 4 },
  end: { side: 'new', line: 5 },
  comments: [comment('Why?')],
  ...extra,
});

test('normalizeReview drops what it cannot trust and keeps the rest', () => {
  const review = normalizeReview(
    {
      verdict: 'ship it',
      summary: 42,
      viewed: ['a.kt', 'a.kt', '../etc/passwd'],
      threads: [
        thread('t1', { quote: [{ t: 'add', s: 'x' }, { t: 'bogus', s: 'y' }], extra: 'field' }),
        thread('t1'),
        thread('bad id!'),
        thread('t2', { comments: [{ id: 'c1', author: 'you', body: '   ' }] }),
        thread('t3', { path: 'not-in-diff.kt' }),
        thread('t4', { start: { side: 'new', line: 0 } }),
        null,
      ],
    },
    model,
  );
  assert.equal(review.verdict, 'comment');
  assert.equal(review.summary, '');
  assert.deepEqual(review.viewed, ['a.kt']);
  assert.deepEqual(review.threads.map((t) => t.id), ['t1', 't3', 't4']);
  assert.deepEqual(review.threads[0].quote, [{ t: 'add', s: 'x' }]);
  assert.equal(review.threads[0].extra, undefined);
  assert.deepEqual([review.threads[1].path, review.threads[1].outdated], [null, 'not-in-diff.kt']);
  assert.deepEqual([review.threads[2].path, review.threads[2].start], ['a.kt', null], 'a bad anchor becomes a file comment');
});

test('formatMarkdown gives the agent verdict, coverage and threads with their code', () => {
  const review = normalizeReview(
    {
      verdict: 'changes',
      summary: 'Fix the open thread.',
      viewed: ['a.kt'],
      threads: [
        thread('t1', { quote: [{ t: 'del', s: 'old()' }, { t: 'add', s: 'val s = "```"' }], comments: [comment('First\nsecond line')] }),
        thread('t2', { resolved: true, start: null, end: null }),
        thread('t3', { comments: [comment('Left as is on purpose.', 'agent')] }),
      ],
    },
    model,
  );
  const result = buildResult(review, model);
  assert.equal(result.verdictLabel, 'changes requested');
  assert.deepEqual(result.files.notViewed, ['b.kt']);
  assert.equal(result.unansweredAgentNotes, 1);
  const md = formatMarkdown(result);
  assert.match(md, /^# Code review: changes requested\n/);
  assert.match(md, /viewed 1 of 2 files\. Not viewed: `b\.kt`/);
  assert.match(md, /## Open threads \(1\)\n\n### 1\. `a\.kt` lines 4–5\n/);
  assert.match(md, /````diff\n-old\(\)\n\+val s = "```"\n````/, 'the fence outgrows backticks in the code');
  assert.match(md, /- \*\*Reviewer:\*\* First\n  second line/);
  assert.match(md, /## Resolved threads \(1\)/);
  assert.match(md, /1 agent note got no reply\./);
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
});

test('an empty approval still says something definite', () => {
  const md = formatMarkdown(buildResult(normalizeReview({ verdict: 'approve', viewed: ['a.kt', 'b.kt'] }, model), model));
  assert.match(md, /# Code review: approved/);
  assert.match(md, /The reviewer viewed every file\./);
  assert.match(md, /No comments\./);
});

test('threadsFromNotes anchors notes and reports the ones it cannot place', () => {
  const { threads, skipped } = threadsFromNotes(
    [
      { path: 'a.kt', line: 3, endLine: 6, body: 'Kept the old name.' },
      { path: 'missing.kt', line: 1, body: 'About a file outside the diff.' },
      { path: 'b.kt', line: 2, body: '' },
    ],
    model,
  );
  assert.equal(threads.length, 2);
  assert.deepEqual([threads[0].start, threads[0].end], [{ side: 'new', line: 3 }, { side: 'new', line: 6 }]);
  assert.equal(threads[0].comments[0].author, 'agent');
  assert.equal(threads[1].path, null);
  assert.equal(skipped.length, 2);
  const again = threadsFromNotes([{ path: 'a.kt', line: 3, endLine: 6, body: 'Kept the old name.' }], model);
  assert.equal(again.threads[0].id, threads[0].id, 'the same note keeps its id between runs');
  assert.throws(() => threadsFromNotes({}, model), TypeError);
});

test('reconcileDraft keeps "viewed" and line anchors only for unchanged files', () => {
  const draft = {
    hashes: { 'a.kt': 'h-a', 'b.kt': 'stale' },
    verdict: 'approve',
    summary: 'wip',
    viewed: ['a.kt', 'b.kt'],
    threads: [thread('t1'), thread('t2', { path: 'b.kt' }), thread('t3', { path: 'removed.kt' })],
  };
  const agentThreads = [thread('agent-1', { comments: [comment('note', 'agent')] }), thread('t1')];
  const review = reconcileDraft(draft, model, agentThreads);
  assert.deepEqual(review.viewed, ['a.kt']);
  assert.equal(review.verdict, 'approve');
  const byId = Object.fromEntries(review.threads.map((t) => [t.id, t]));
  assert.deepEqual(byId.t1.start, { side: 'new', line: 4 });
  assert.deepEqual([byId.t2.path, byId.t2.start, byId.t2.outdated], ['b.kt', null, 'line 5, before the file changed']);
  assert.deepEqual([byId.t3.path, byId.t3.outdated], [null, 'removed.kt']);
  assert.ok(byId['agent-1'], 'agent notes are added');
  assert.equal(review.threads.filter((t) => t.id === 't1').length, 1, 'a saved thread wins over the same agent note');
  assert.equal(reconcileDraft(null, model, []).verdict, null, 'no draft means no verdict chosen yet');
});
