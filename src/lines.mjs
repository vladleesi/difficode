// Finds where the lines of a file went when it was edited. Pure, so it is tested on plain arrays.

/** Pairs of lines that occur once on each side, in the longest order both sides agree on. */
function anchors(before, a, aEnd, after, b, bEnd) {
  const seen = new Map();
  const note = (line, side, i) => {
    const entry = seen.get(line) ?? { a: -1, b: -1, twice: false };
    if (entry[side] >= 0) entry.twice = true;
    entry[side] = i;
    seen.set(line, entry);
  };
  for (let i = a; i < aEnd; i++) note(before[i], 'a', i);
  for (let i = b; i < bEnd; i++) if (seen.has(after[i])) note(after[i], 'b', i);
  const pairs = [...seen.values()].filter((e) => !e.twice && e.b >= 0);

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
  while (parts.length && left >= 0) {
    let [a, aEnd, b, bEnd] = parts.pop();
    left -= aEnd - a + bEnd - b;
    while (a < aEnd && b < bEnd && before[a] === after[b]) to[a++] = b++;
    while (a < aEnd && b < bEnd && before[aEnd - 1] === after[bEnd - 1]) to[--aEnd] = --bEnd;
    if (a === aEnd || b === bEnd) continue;
    const fixed = anchors(before, a, aEnd, after, b, bEnd);
    if (!fixed.length) continue;
    for (const pair of fixed) {
      parts.push([a, pair.a, b, pair.b]);
      [a, b] = [pair.a, pair.b];
    }
    parts.push([a, aEnd, b, bEnd]);
  }
  return to;
}
