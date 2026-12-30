import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasOpenWork, isAnswered, openThreads, reconcileDraft } from '../src/rounds.mjs';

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
const reconcile = (draft, { agent = none, lines = [], on = model } = {}) => reconcileDraft(draft, on, agent, async () => lines);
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

test('a thread follows its code to the closest place it is found', async () => {
  const follow = async (t, lines) => (await reconcile({ hashes: {}, threads: [thread('t', t)] }, { lines })).review.threads[0];
  const block = { quote: add('val a = 1', 'val b = 2') };
  assert.deepEqual(place(await follow(block, ['x', 'val a = 1', 'val b = 2'])), [2, 3]);
  const twice = ['val a = 1', 'val b = 2', 'x', 'x', 'val a = 1', 'val b = 2'];
  assert.deepEqual(place(await follow(block, twice)), [5, 6], 'the copy near the old place');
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
  assert.deepEqual(openThreads({ ...review, verdict: 'approve' }), open, 'an approval closes nothing by itself');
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
