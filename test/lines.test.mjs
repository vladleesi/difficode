import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchLines } from '../src/lines.mjs';

const lines = (text) => text.split(' ');

test('every line that stayed is found where it is now', () => {
  assert.deepEqual(matchLines(lines('a b c'), lines('a b c')), [0, 1, 2]);
  assert.deepEqual(matchLines(lines('a b c'), lines('x a b y c')), [1, 2, 4]);
  assert.deepEqual(matchLines(lines('a b c'), lines('a c')), [0, -1, 1]);
  assert.deepEqual(matchLines(lines('a b c'), lines('x y')), [-1, -1, -1]);
  assert.deepEqual([matchLines([], ['a']), matchLines(['a'], [])], [[], [-1]]);
});

test('lines that read the same are told apart by those around them', () => {
  assert.deepEqual(matchLines(lines('one } two } three }'), lines('new } one } two } three }')), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(matchLines(lines('f1 return f2 return'), lines('f1 throw f2 return')), [0, -1, 2, 3], 'the changed one is not the other one');
});

test('a file made to need a round for every line ends soon, with nothing wrong in it', () => {
  const before = ['s'];
  const after = ['t'];
  for (let i = 0; i < 25_000; i++) {
    before.push(`m${i}`, `m${i + 2}`, `a${i}`);
    after.push(`m${i}`, `m${i + 2}`, `b${i}`);
  }
  const started = performance.now();
  const to = matchLines(before, after);
  assert.ok(performance.now() - started < 10_000);
  assert.ok(to.every((at, i) => at < 0 || after[at] === before[i]));
});

test('for any edit, matched lines read the same and keep their order', () => {
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 300; round++) {
    const before = Array.from({ length: random(40) }, () => 'abcdefgh'[random(8)]);
    const after = before.flatMap((s) => [[s], [], [s, 'z'], [s], [s], ['y']][random(6)]);
    const to = matchLines(before, after);
    const kept = to.filter((i) => i >= 0);
    assert.equal(to.length, before.length);
    assert.ok(to.every((at, i) => at < 0 || after[at] === before[i]), `round ${round}`);
    assert.ok(kept.every((at, i) => i === 0 || at > kept[i - 1]), `round ${round}`);
  }
});
