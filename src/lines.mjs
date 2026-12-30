// Finds where the lines of a file went when it was edited. Pure, so it is tested on plain arrays.

/** Gives every text a number, with room to note where it stands on each side. Made once, because rounds can be many. */
function numbered(before, after) {
  const numbers = new Map();
  const number = (line) => {
    let n = numbers.get(line);
    if (n === undefined) numbers.set(line, (n = numbers.size));
    return n;
  };
  const sides = { before: Int32Array.from(before, number), after: Int32Array.from(after, number) };
  const places = () => new Int32Array(numbers.size);
  return { ...sides, round: 0, seenIn: places(), inBefore: places(), inAfter: places() };
}

const NOWHERE = -1;
const TWICE = -2;

/** Pairs of lines that occur once on each side, in the longest order both sides agree on. */
function anchors(book, a, aEnd, b, bEnd) {
  const { before, after, seenIn, inBefore, inAfter } = book;
  const round = ++book.round;
  for (let i = a; i < aEnd; i++) {
    const n = before[i];
    inBefore[n] = seenIn[n] === round ? TWICE : i;
    inAfter[n] = NOWHERE;
    seenIn[n] = round;
  }
  for (let i = b; i < bEnd; i++) {
    const n = after[i];
    if (seenIn[n] === round) inAfter[n] = inAfter[n] === NOWHERE ? i : TWICE;
  }
  const pairs = [];
  for (let i = a; i < aEnd; i++) if (inBefore[before[i]] === i && inAfter[before[i]] >= 0) pairs.push({ a: i, b: inAfter[before[i]] });

  // The longest run of pairs that also rises on the other side (patience sorting).
  const ends = [];
  for (const pair of pairs) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ends[middle].b < pair.b) low = middle + 1;
      else high = middle;
    }
    pair.previous = ends[low - 1];
    ends[low] = pair;
  }
  const run = [];
  for (let pair = ends.at(-1); pair; pair = pair.previous) run.push(pair);
  return run.reverse();
}

/**
 * For every line of `before` its index in `after`, or -1 when it did not stay. A line that is there several times is
 * told apart by the lines around it.
 */
export function matchLines(before, after) {
  const to = new Array(before.length).fill(-1);
  const parts = [[0, before.length, 0, after.length]];
  // Real files are done after a few rounds. One that is made to need thousands of them keeps what was found so far.
  let left = 50 * (before.length + after.length);
  let book = null;
  while (parts.length && left >= 0) {
    let [a, aEnd, b, bEnd] = parts.pop();
    left -= aEnd - a + bEnd - b;
    while (a < aEnd && b < bEnd && before[a] === after[b]) to[a++] = b++;
    while (a < aEnd && b < bEnd && before[aEnd - 1] === after[bEnd - 1]) to[--aEnd] = --bEnd;
    if (a === aEnd || b === bEnd) continue;
    book ??= numbered(before, after);
    const fixed = anchors(book, a, aEnd, b, bEnd);
    if (!fixed.length) continue;
    for (const pair of fixed) {
      parts.push([a, pair.a, b, pair.b]);
      [a, b] = [pair.a, pair.b];
    }
    parts.push([a, aEnd, b, bEnd]);
  }
  return to;
}
