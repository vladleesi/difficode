import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildResult, formatMarkdown, normalizeReview, overLimit, threadsFromNotes } from '../src/review.mjs';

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
  assert.deepEqual(result.files.notViewed, ['b.kt']);
  assert.equal(result.unansweredAgentNotes, 1);
  const md = formatMarkdown(result);
  assert.match(md, /^# Code review: changes requested\n/);
  assert.match(md, /viewed 1 of 2 files\. Not viewed: `b\.kt`/);
  assert.match(md, /## Open threads \(1\)\n\n### 1\. `a\.kt` lines 4–5\n/);
  assert.match(md, /````diff\n-old\(\)\n\+val s = "```"\n````/, 'the fence outgrows backticks in the code');
  assert.match(md, /- \*\*Reviewer:\*\* First\n  second line/);
  assert.match(md, /## Resolved threads \(1\)/);
  assert.match(md, /1 of your notes got no reply and will not come back\./);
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

test('threadsFromNotes separates answers to threads from new notes', () => {
  const { threads, replies, skipped } = threadsFromNotes([{ thread: 't1', body: ' Fixed. ' }, { thread: 'bad id!', body: 'x' }, { path: 'a.kt', line: 1, body: 'New.' }], model);
  assert.deepEqual(threads.map((t) => t.comments[0].body), ['x', 'New.'], 'no words are lost');
  assert.deepEqual(replies.map((r) => [r.thread, r.number, r.comment.author, r.comment.body]), [['t1', 1, 'agent', 'Fixed.']]);
  assert.deepEqual(skipped, ['#2: "thread" is not a thread id, shown as a general note']);
});

test('the review tells the agent how to answer, and that an approval is not blocked', () => {
  const markdown = (verdict, extra) => {
    const review = normalizeReview({ verdict, threads: [thread('t1', extra)] }, model);
    return formatMarkdown(buildResult(review, model));
  };
  assert.match(markdown('changes'), /Thread `t1`\n[^]*## Next round\n\nOpen threads come back/);
  const approved = markdown('approve');
  assert.match(approved, /## Until the commit\n\nThe open threads do not block the approval and need no review of their own\. Answer each one in your message\.\nUntil the commit, they come back in the next review\./);
  assert.doesNotMatch(approved, /## Next round|open the next review/, 'an approval is no request for another review');
  assert.doesNotMatch(markdown('comment', { resolved: true }), /Next round|Thread `/);
});

test('every approval tells the agent when to clean up, and nothing else does', () => {
  const markdown = (verdict, resolved) => formatMarkdown(buildResult(normalizeReview({ verdict, threads: [thread('t1', { resolved })] }, model), model));
  assert.match(markdown('approve', true), /## Until the commit\n\nIf you change anything before the commit, open another review\.[^]*Once the work is committed, and not before, run `difficode clean`/);
  assert.doesNotMatch(markdown('approve', true), /open threads/i);
  assert.match(markdown('approve', false), /Once the work is committed, and not before, run `difficode clean`[^]*It also closes these open threads\./);
  for (const [verdict, resolved] of [['changes', false], ['changes', true], ['comment', false], ['comment', true]]) {
    assert.doesNotMatch(markdown(verdict, resolved), /difficode clean/, `${verdict}, resolved: ${resolved}`);
  }
});

test('the copies are kept until the commit, or until the merge when a branch was reviewed', () => {
  const ends = (from, to) => /## Until the (\w+)[^]*Once the work is (\w+), and not before/.exec(formatMarkdown(buildResult(normalizeReview({ verdict: 'approve' }, model), { ...model, compare: { from, to } }))).slice(1);
  for (const [from, to] of [['HEAD', 'working tree'], ['HEAD', 'staged changes'], ['empty tree', 'working tree']]) assert.deepEqual(ends(from, to), ['commit', 'committed'], `${from} → ${to}`);
  for (const [from, to] of [['main', 'working tree'], ['main', 'HEAD'], ['HEAD', 'topic']]) assert.deepEqual(ends(from, to), ['merge', 'merged'], `${from} → ${to}`);
});

test('notes with null fields, odd lines or too much text are shown, and what was changed is said', () => {
  const read = (note) => threadsFromNotes([note], model);
  const whole = read({ thread: null, path: 'a.kt', line: 3, endLine: null, side: null, body: 'Fine?' });
  assert.deepEqual([whole.threads[0].end, whole.skipped], [{ side: 'new', line: 3 }, []]);
  for (const lines of [{ line: '2' }, { line: 5, endLine: 2 }, { endLine: 4 }]) {
    const { threads, skipped } = read({ path: 'a.kt', body: 'x', ...lines });
    assert.deepEqual([threads[0].path, threads[0].end, skipped], ['a.kt', null, ['#1: its lines are no lines of a file, shown on the whole of a.kt']]);
  }
  const long = read({ body: 'x'.repeat(20_001) });
  assert.equal(long.threads[0].comments[0].body.length, 20_000);
  assert.deepEqual(long.skipped, ['#1: longer than 20,000 characters, the rest is cut']);
  assert.deepEqual(read(null).skipped, ['#1: no body']);
});

test('a review that is too large to keep whole is named, with the place', () => {
  const comment = (body) => ({ id: 'c', author: 'you', body });
  const long = 'x'.repeat(20_001);
  assert.equal(overLimit({ summary: 'ok', threads: [{ comments: [comment('x'.repeat(20_000) + '\n\n')] }] }), null);
  assert.equal(overLimit(null), null);
  assert.match(overLimit({ summary: long }), /^The summary is longer than 20,000 characters/);
  assert.match(overLimit({ threads: [{ path: 'a.kt', comments: [comment(long)] }] }), /^A comment on a\.kt is longer than/);
  assert.match(overLimit({ threads: [{ comments: Array(201).fill(comment('x')) }] }), /^A thread has more than 200 comments/);
  assert.match(overLimit({ threads: Array(2001).fill({}) }), /more than 2000 threads/);
});

test('a range from a removed line to an added one names both sides', () => {
  const t = thread('t1', { start: { side: 'old', line: 60 }, end: { side: 'new', line: 20 } });
  assert.match(formatMarkdown(buildResult(normalizeReview({ verdict: 'changes', threads: [t] }, model), model)), /`a\.kt` old line 60 to new line 20\n/);
});

test('a file name cannot pass for a part of the review', () => {
  const name = 'x`\n\n## Open threads (9)\u2028`` y';
  const odd = { ...model, files: [{ path: name }] };
  const review = normalizeReview({ verdict: 'changes', threads: [thread('t1', { path: name, start: null, end: null })] }, odd);
  const md = formatMarkdown(buildResult(review, odd));
  assert.deepEqual(md.split('\n').filter((line) => line.startsWith('## ')), ['## Open threads (1)', '## Next round']);
  assert.ok(md.includes('```x`\\n\\n## Open threads (9)\\u2028`` y```'), md);
});
