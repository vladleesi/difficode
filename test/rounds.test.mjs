import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasOpenWork, isAnswered, openThreads, reconcileDraft, withoutApproved } from '../src/rounds.mjs';

const said = (body, author = 'you', extra = {}) => ({ id: `c-${body.length}-${author}`, author, body, at: 1, ...extra });
const at = (line, side = 'new') => ({ side, line });
const thread = (id, extra = {}) => ({ id, path: 'a.kt', start: at(4), end: at(5), quote: [], comments: [said('Why?')], ...extra });
const sent = (id, extra = {}) => thread(id, { comments: [said('Why?', 'you', { sent: true })], ...extra });
const add = (...lines) => lines.map((s) => ({ t: 'add', s }));
const model = {
  branch: 'main',
  files: [
    { path: 'a.kt', hash: 'h-a', hunks: [] },
    { path: 'b.kt', hash: 'h-b', hunks: [{ rows: [{ t: 'ctx', o: 7, n: 7, s: 'keep()' }, { t: 'del', o: 8, s: 'drop()' }, { t: 'add', n: 8, s: 'take()' }] }] },
  ],
};
const none = { threads: [], replies: [] };
const reconcile = (draft, { agent = none, lines = [], on = model, ...known } = {}) => reconcileDraft(draft, on, agent, async () => lines, known);
const place = ({ start, end }) => [start?.line ?? null, end?.line ?? null];

test('"viewed" and exact places survive only in files whose patch is the same', async () => {
  const draft = {
    hashes: { 'a.kt': 'h-a', 'b.kt': 'stale' },
    verdict: 'approve',
    viewed: ['a.kt', 'b.kt'],
    threads: [thread('t1'), thread('t2', { path: 'b.kt', quote: add('old()') }), thread('t3', { path: 'removed.kt', quote: add('bye()') }), null, { id: 't4' }],
  };
  const agent = { threads: [thread('agent-1', { comments: [said('note', 'agent')] }), thread('t1')] };
  const { review } = await reconcile(draft, { agent });
  assert.deepEqual([review.viewed, review.verdict], [['a.kt'], 'approve']);
  const byId = Object.fromEntries(review.threads.map((t) => [t.id, t]));
  assert.deepEqual(place(byId.t1), [4, 5]);
  assert.deepEqual([byId.t2.path, byId.t2.start, byId.t2.outdated], ['b.kt', null, 'lines 4–5, before the code changed']);
  assert.deepEqual(byId.t2.quote, add('old()'), 'the code it was about stays readable');
  assert.deepEqual([byId.t3.path, byId.t3.outdated, byId.t3.quote], [null, 'removed.kt', add('bye()')]);
  assert.deepEqual(review.threads.map((t) => t.id), ['t1', 't2', 't3', 'agent-1'], 'agent notes are added, and a saved thread wins over the same note');
  assert.equal((await reconcile(null)).review.verdict, null, 'no draft means no verdict chosen yet');
});

test('without a copy of the earlier code, a thread follows its code only when there is one place for it', async () => {
  const follow = async (t, lines) => (await reconcile({ hashes: {}, threads: [thread('t', t)] }, { lines })).review.threads[0];
  const block = { quote: add('val a = 1', 'val b = 2') };
  assert.deepEqual(place(await follow(block, ['x', 'val a = 1', 'val b = 2'])), [2, 3]);
  const twice = ['val a = 1', 'val b = 2', 'x', 'x', 'val a = 1', 'val b = 2'];
  assert.deepEqual(place(await follow(block, twice)), [null, null], 'either copy could be the wrong one');
  assert.deepEqual(place(await follow(block, ['val a = 1', 'x', 'val b = 2'])), [null, null], 'a block that was split is not the same code');
  assert.deepEqual(place(await follow({ quote: add('}', '') }, ['}', ''])), [null, null], 'a lone brace says nothing');
  assert.deepEqual(place(await follow({ start: at(1), end: at(50), quote: add('last()') }, [...Array(59).fill('x'), 'last()'])), [11, 60], 'a long range keeps its length');
  assert.deepEqual(place(await follow({ quote: undefined }, ['x'])), [null, null]);

  const old = { path: 'b.kt', start: at(2, 'old'), end: at(2, 'old'), quote: [{ t: 'del', s: 'drop()' }] };
  assert.deepEqual((await follow(old, [])).end, at(8, 'old'), 'a removed line is looked up in the diff');
  assert.deepEqual(place(await follow({ ...old, quote: [{ t: 'del', s: 'other()' }] }, [])), [null, null]);
});

test('only threads the reviewer left open go to the next round', () => {
  const review = {
    verdict: 'changes',
    threads: [thread('open'), thread('done', { resolved: true }), thread('note', { comments: [said('fyi', 'agent')] })],
  };
  const open = openThreads(review);
  assert.deepEqual(open.map((t) => t.id), ['open']);
  assert.equal(open[0].comments[0].sent, true);
  assert.equal(review.threads[0].comments[0].sent, undefined, 'the submitted review itself is left alone');
  const approved = openThreads({ ...review, verdict: 'approve' });
  assert.deepEqual(approved.map((t) => t.id), ['open'], 'an approval closes nothing by itself');
  assert.equal(approved[0].comments[0].approved, true);
  assert.deepEqual(openThreads({ verdict: 'changes', threads: approved }), open, 'the last verdict counts');
});

test('once the work is done, only open threads of an approval are dropped', () => {
  const ok = { sent: true, approved: true };
  const approved = (id, extra = {}) => thread(id, { comments: [said('Why?', 'you', ok), said('Because.', 'agent')], ...extra });
  const more = approved('more', { comments: [said('Why?', 'you', ok), said('And this?')] });
  const note = thread('note', { comments: [said('fyi', 'agent')] });
  const keep = [sent('changes'), thread('unsent'), more, note, null, { id: 'damaged' }];
  const parked = { done: [approved('p1')], waiting: [approved('p2'), sent('p3')], broken: 'x' };
  const stored = { branch: 'main', summary: 'Half a thought', revision: 'r1', threads: [approved('t1'), ...keep], parked };
  const before = structuredClone(stored);
  const { draft, dropped } = withoutApproved(stored);
  assert.equal(dropped, 3);
  assert.deepEqual(draft, { ...stored, threads: keep, parked: { waiting: [sent('p3')], broken: 'x' } });
  assert.deepEqual(stored, before, 'the stored draft itself is left alone');
  assert.equal(hasOpenWork(withoutApproved({ threads: [approved('t1')], parked: { other: [approved('t2')] } }).draft), false);
  for (const nothing of [null, {}, { threads: 'broken' }, { threads: [sent('t1')], parked: {} }]) {
    assert.deepEqual(withoutApproved(nothing), { draft: nothing, dropped: 0 });
  }
});

test('the mark of an approval stays when the page saves the review again', async () => {
  const [open] = openThreads({ verdict: 'approve', threads: [thread('t')] });
  const { review } = await reconcile({ hashes: { 'a.kt': 'h-a' }, threads: [open] });
  assert.equal(withoutApproved(review).dropped, 1);
});

test('an answer is added once in a round, and again in the next one', async () => {
  const comment = { id: 'reply-1', author: 'agent', body: 'Done.', at: 0 };
  const agent = { threads: [], replies: [{ thread: 't', comment }, { thread: 'unknown', comment: { ...comment, id: 'reply-2' } }] };
  const bodies = (review) => review.threads[0].comments.map((c) => c.body);
  const first = (await reconcile({ hashes: { 'a.kt': 'h-a' }, threads: [sent('t')] }, { agent })).review;
  assert.deepEqual(bodies(first), ['Why?', 'Done.']);
  assert.ok(isAnswered(first.threads[0]));
  const again = (await reconcile({ hashes: { 'a.kt': 'h-a' }, threads: first.threads }, { agent })).review;
  assert.deepEqual(bodies(again), ['Why?', 'Done.'], 'the same round opened twice');
  assert.equal(again.threads.length, 2, 'the answer without a thread is there once as well');

  const next = openThreads({ verdict: 'changes', threads: [first.threads[0]] });
  assert.ok(isAnswered(next[0]), 'left open without a word, it is not waiting for the agent');
  const asked = { comments: [...next[0].comments, said('Not yet.')] };
  assert.ok(isAnswered(asked), 'the agent does not know about it yet');
  assert.equal(isAnswered(openThreads({ verdict: 'changes', threads: [{ ...next[0], ...asked }] })[0]), false);
  const second = (await reconcile({ hashes: { 'a.kt': 'h-a' }, threads: next }, { agent })).review;
  assert.deepEqual(bodies(second), ['Why?', 'Done.', 'Done.']);
  assert.equal(new Set(second.threads[0].comments.map((c) => c.id)).size, 3);
});

test('threads of another branch wait until that branch is reviewed again', async () => {
  const draft = { branch: 'main', hashes: {}, threads: [sent('here'), sent('there', { path: 'only-on-main.kt' }), thread('unsent', { path: 'only-on-main.kt' })] };
  const feature = await reconcile(draft, { on: { ...model, branch: 'feature' } });
  assert.deepEqual(feature.review.threads.map((t) => t.id), ['here', 'unsent'], 'the same files and unsent comments come along');
  assert.deepEqual(feature.parked.main.map((t) => t.id), ['there']);

  const other = await reconcile({ branch: 'feature', hashes: {}, threads: [], parked: feature.parked }, { on: { ...model, branch: 'other' } });
  assert.deepEqual([other.review.threads.length, Object.keys(other.parked)], [0, ['main']]);
  const back = await reconcile({ branch: 'other', hashes: {}, threads: [], parked: other.parked });
  assert.deepEqual([back.review.threads.map((t) => t.id), back.parked], [['there'], {}]);
});

test('a stored draft is needed while it has open threads or text that was not sent', () => {
  const note = thread('n1', { comments: [said('On purpose.', 'agent')] });
  for (const draft of [null, {}, { threads: 'broken' }, { summary: ' ', threads: [note], parked: {} }, { threads: [sent('t1', { resolved: true })] }]) {
    assert.equal(hasOpenWork(draft), false, JSON.stringify(draft));
  }
  for (const draft of [{ summary: 'Half a thought' }, { threads: [sent('t1')] }, { threads: [], parked: { other: [sent('t1')] } }, { threads: [thread('t1', { resolved: true })] }]) {
    assert.equal(hasOpenWork(draft), true, JSON.stringify(draft));
  }
});

test('a thread stays on its own line when others read the same', async () => {
  const before = ['switch (x) {', 'case 1:', 'break;', 'case 2:', 'break;', '}'];
  const follow = async (lines, line, extra = {}) => {
    const t = thread('t', { start: at(line), end: at(line), quote: add(before[line - 1]), ...extra });
    const { review } = await reconcile({ hashes: { 'a.kt': 'h-before' }, threads: [t] }, { lines, earlier: async (_, hash) => (hash === 'h-before' ? before : null) });
    return review.threads[0];
  };
  assert.deepEqual(place(await follow(['a', 'b', 'c', ...before], 5)), [8, 8], 'not the first break, which is closer to line 5 now');
  assert.deepEqual(place(await follow(['new', ...before], 6)), [7, 7], 'also for a lone brace');
  assert.deepEqual(place(await follow(['new', ...before], 5, { start: at(4), quote: [] })), [5, 6], 'a note without a quote');
  const changed = await follow(before.with(4, 'return;'), 5);
  assert.deepEqual([changed.start, changed.outdated], [null, 'line 5, before the code changed'], 'the other break was there before');
  const moved = ['case 2:', 'unique();', 'x', 'y'];
  const { review } = await reconcile(
    { hashes: { 'a.kt': 'h' }, threads: [thread('t', { start: at(2), end: at(2), quote: add('unique();') })] },
    { lines: ['x', 'y', 'case 2:', 'unique();'], earlier: async () => moved },
  );
  assert.deepEqual(place(review.threads[0]), [4, 4], 'code that moved is found');
});

test('a function moved below another one keeps its comment, although each of its lines alone could be the other one', async () => {
  const load = ['function load() {', '  return read();', '}'];
  const save = ['function save() {', '  return write();', '}'];
  const earlier = async () => [...load, '', ...save, ''];
  const draft = { hashes: { 'a.kt': 'h' }, threads: [thread('t', { start: at(1), end: at(3), quote: add(...load) })] };
  const moved = await reconcile(draft, { lines: [...save, '', ...load, ''], earlier });
  assert.deepEqual(place(moved.review.threads[0]), [5, 7]);
  const twice = await reconcile(draft, { lines: [...save, '', ...load, '', ...load, ''], earlier });
  assert.deepEqual(place(twice.review.threads[0]), [null, null], 'no guess between two copies');
});

test('a removed line keeps its number while the old file is the same, and is not looked for elsewhere', async () => {
  const old = thread('t', { path: 'b.kt', start: at(8, 'old'), end: at(8, 'old'), quote: [{ t: 'del', s: 'drop()' }] });
  const on = (rows) => ({ ...model, files: [{ path: 'b.kt', hash: 'new', hunks: [{ rows }] }] });
  const follow = async (rows) => (await reconcile({ hashes: {}, threads: [old] }, { on: on(rows), sameBase: true })).review.threads[0];
  assert.deepEqual((await follow([{ t: 'del', o: 8, s: 'drop()' }, { t: 'del', o: 65, s: 'drop()' }])).end, at(8, 'old'));
  assert.equal((await follow([{ t: 'del', o: 65, s: 'drop()' }])).end, null, 'the removed line is back');
});

test('a file too large to be read whole is followed by the lines in its diff', async () => {
  const t = thread('t', { path: 'b.kt', start: at(3), end: at(3), quote: add('take()') });
  const { review } = await reconcileDraft({ hashes: {}, threads: [t] }, model, none, async () => null);
  assert.deepEqual(place(review.threads[0]), [8, 8]);
});

test('threads come along to a branch that goes on with the same work', async () => {
  const draft = { branch: 'main', hashes: {}, threads: [sent('general', { path: null, start: null, end: null })] };
  const { review, parked } = await reconcile(draft, { on: { ...model, branch: 'feature' }, sameWork: true });
  assert.deepEqual([review.threads.map((t) => t.id), parked], [['general'], {}]);
});

test('a damaged entry in a stored draft does not take the others with it', async () => {
  const threads = [null, 'x', { id: 'a', comments: 'x' }, sent('b', { quote: [null] }), { ...sent('c'), comments: [null, ...sent('c').comments] }];
  assert.deepEqual((await reconcile({ hashes: {}, threads })).review.threads.map((t) => t.id), ['b', 'c']);
  assert.equal(hasOpenWork({ threads }), true);
  const parked = { main: sent('x'), other: [sent('d')] };
  assert.deepEqual((await reconcile({ branch: 'other', parked })).review.threads, [], 'also without a list of threads');
});
