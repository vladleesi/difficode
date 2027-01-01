// What one review hands to the next: open threads, the agent's answers, and which files were already viewed.

import { matchLines } from './lines.mjs';
import { linesOf, MAX_QUOTE_ROWS, MAX_QUOTE_TEXT, normalizeReview } from './review.mjs';

const isObject = (value) => Boolean(value) && typeof value === 'object';
const objects = (list) => (Array.isArray(list) ? list.filter(isObject) : []);
/** The threads of a stored list that can be read. A damaged one must not take the others with it. */
const readable = (list) =>
  objects(list).filter((t) => Array.isArray(t.comments)).map((t) => ({ ...t, quote: objects(t.quote), comments: objects(t.comments) }));

const byReviewer = (t) => t.comments.some((c) => c.author === 'you');
/** Part of a review the agent already got. */
export const isCarried = (t) => t.comments.some((c) => c.sent);
/** The agent had the last word on what it got. A comment that is not sent yet does not count. */
export const isAnswered = (t) => t.comments.filter((c) => c.sent || c.author === 'agent').at(-1)?.author === 'agent';

/**
 * The threads of a sent review that stay open. An approval can come with remarks, so it closes none by itself. It marks
 * them, and `withoutApproved` drops them once the work is done. The last verdict counts, so another one takes the mark away.
 */
export function openThreads(review) {
  const mark = ({ approved, ...c }) => ({ ...c, sent: true, ...(review.verdict === 'approve' ? { approved: true } : {}) });
  return review.threads.filter((t) => !t.resolved && byReviewer(t)).map((t) => ({ ...t, comments: t.comments.map(mark) }));
}

/** True when a stored draft has words of the reviewer that are still needed: open threads, of any branch, or unsent text. */
export function hasOpenWork(draft) {
  const threads = [draft?.threads, ...Object.values(draft?.parked ?? {})].flatMap(readable);
  const needed = (t) => t.comments.some((c) => c.author === 'you' && !(t.resolved && c.sent));
  return Boolean(draft?.summary?.trim?.()) || threads.some(needed);
}

/**
 * A stored draft without the open threads that were approved, of any branch, and how many those were. A thread with
 * a comment that was not sent stays, and so does everything that cannot be read.
 */
export function withoutApproved(draft) {
  let dropped = 0;
  const approved = (t) => byReviewer(t) && t.comments.every((c) => c.author !== 'you' || (c.sent && c.approved));
  const rest = (list) => {
    if (!Array.isArray(list)) return list;
    const kept = list.filter((raw) => !readable([raw]).some((t) => !t.resolved && approved(t)));
    dropped += list.length - kept.length;
    return kept;
  };
  const threads = rest(draft?.threads);
  const parked = Object.entries(draft?.parked ?? {}).map(([branch, list]) => [branch, rest(list)]);
  return { draft: dropped ? { ...draft, threads, parked: Object.fromEntries(parked.filter(([, list]) => list?.length !== 0)) } : draft, dropped };
}

/**
 * Where `wanted` stands in `rows` as one block. -1 when it is gone, or there is more than one such place. `cameFrom`
 * has the earlier index of the rows that stayed: a block that was one before is other code that reads the same.
 */
function findBlock(rows, wanted, cameFrom = new Map()) {
  // A lone brace or an empty line is everywhere, so finding one says nothing.
  if (!wanted.some((s) => /[\p{L}\p{N}]/u.test(s))) return -1;
  let found = -1;
  for (let i = 0; i + wanted.length <= rows.length; i++) {
    if (!wanted.every((s, k) => rows[i + k].s.slice(0, MAX_QUOTE_TEXT) === s && rows[i + k].line === rows[i].line + k)) continue;
    if (cameFrom.has(i) && wanted.every((_, k) => cameFrom.get(i + k) === cameFrom.get(i) + k)) continue;
    if (found >= 0) return -1; // a guess could put the comment on the wrong one
    found = i;
  }
  return found;
}

/**
 * The thread's anchors in the file as it is now, or null when its code is gone. Never a guess: a comment on the wrong
 * line says something else.
 */
async function follow(thread, file, code) {
  const { side } = thread.end;
  let wanted = thread.quote.filter((r) => r.t !== (side === 'old' ? 'add' : 'del')).map((r) => r.s);
  // A note of the agent has no quote until the page saves it. Its line is in the copy of the earlier code.
  const compared = side === 'new' ? await code.compared(file.path) : null;
  if (!wanted.length && compared?.before) {
    const first = thread.start.side === side ? thread.start.line - 1 : thread.end.line - 1;
    wanted = compared.before.slice(first, thread.end.line).slice(-MAX_QUOTE_ROWS).map((s) => s.slice(0, MAX_QUOTE_TEXT));
  }
  if (!wanted.length) return null;
  const from = thread.end.line - wanted.length + 1;
  const rowsOf = (type, at) => (file.hunks ?? []).flatMap((h) => h.rows.filter((r) => r.t !== type).map((r) => ({ line: r[at], s: r.s })));

  let rows;
  let at = -1;
  if (side === 'old') {
    rows = rowsOf('add', 'o');
    if (code.sameBase) {
      // The old file is the same one, so the line has the number it had. Without it the removed line is back.
      at = rows.findIndex((r) => r.line === from);
      if (!wanted.every((s, k) => rows[at + k]?.line === from + k && rows[at + k].s.slice(0, MAX_QUOTE_TEXT) === s)) return null;
    } else at = findBlock(rows, wanted);
  } else {
    const { before, now, to } = compared;
    // Without the text, as for a very large file, there are still the lines in the diff.
    rows = now ? now.map((s, i) => ({ line: i + 1, s })) : rowsOf('del', 'n');
    if (to && wanted.every((s, k) => before[from - 1 + k]?.slice(0, MAX_QUOTE_TEXT) === s)) {
      const first = to[from - 1];
      if (first >= 0 && wanted.every((_, k) => to[from - 1 + k] === first + k)) at = first;
    }
    if (at < 0) {
      // It did not stay, but it can have moved. A single line of it, such as a brace, can still be taken for one that stayed.
      at = findBlock(rows, wanted, new Map((to ?? []).map((now, then) => [now, then])));
    }
  }
  if (at < 0) return null;
  const last = rows[at + wanted.length - 1].line;
  // A quote holds the end of a long range only, so the start keeps its distance.
  const length = thread.start.side === side ? thread.end.line - thread.start.line : 0;
  return { start: { side, line: Math.max(1, Math.min(rows[at].line, last - length)) }, end: { side, line: last } };
}

/**
 * Brings a saved draft, or what a sent review left open, to the diff being served now. "Viewed" survives only
 * for files whose patch is unchanged. A thread follows its code. When the code is gone it moves to its file and
 * says where it was, and when the file is gone it becomes a general one. Open threads of another branch are
 * parked under its name until that branch is reviewed again.
 *
 * @param {object | null} draft what the store has
 * @param {object} model the diff model from `collect`
 * @param {{ threads: object[], replies?: object[] }} agent from `threadsFromNotes`
 * @param {(path: string) => Promise<string[] | null>} readNewSide
 * @param {object} [known] what is known about the code of the draft
 * @param {(path: string, hash: string) => Promise<string[] | null>} [known.earlier] the lines a file had then
 * @param {boolean} [known.sameBase] the diff still starts from the same commit
 * @param {boolean} [known.sameWork] the branch has another name, but it is the same work
 * @returns {Promise<{ review: object, parked: Record<string, object[]> }>}
 */
export async function reconcileDraft(draft, model, agent, readNewSide, { earlier = async () => null, sameBase = false, sameWork = false } = {}) {
  const byPath = new Map(model.files.map((f) => [f.path, f]));
  const hashes = draft?.hashes && typeof draft.hashes === 'object' ? draft.hashes : {};
  const unchanged = (p) => byPath.has(p) && hashes[p] === byPath.get(p).hash;
  const otherBranch = typeof draft?.branch === 'string' && draft.branch !== model.branch && !sameWork;
  const parked = new Map(Object.entries(draft?.parked && typeof draft.parked === 'object' ? draft.parked : {}));
  const own = readable(draft?.threads);
  const saved = [...own, ...readable(parked.get(model.branch))];
  parked.delete(model.branch);
  const files = new Map();
  const compare = async (p) => {
    const [before, now] = await Promise.all([earlier(p, hashes[p]), readNewSide(p)]);
    return { before, now, to: before && now ? matchLines(before, now) : null };
  };
  const code = { sameBase, compared: (p) => (files.has(p) ? files : files.set(p, compare(p))).get(p) };
  const threads = [];
  const left = [];
  for (const t of saved) {
    // Another branch is another piece of work, unless the same files are on it. Unsent comments always stay.
    if (otherBranch && own.includes(t) && isCarried(t) && !byPath.has(t.path)) {
      left.push(t);
      continue;
    }
    if (!t.path || !t.start || !t.end || unchanged(t.path)) {
      threads.push(t);
      continue;
    }
    const place = byPath.has(t.path) ? await follow(t, byPath.get(t.path), code) : null;
    if (place) threads.push({ ...t, ...place });
    else {
      threads.push({ ...t, start: null, end: null, outdated: byPath.has(t.path) ? `${linesOf(t)}, before the code changed` : t.path });
    }
  }

  if (left.length) parked.set(draft.branch, left);

  for (const { thread, comment } of agent.replies ?? []) {
    const known = threads.find((t) => t.id === thread);
    if (!known) {
      if (!threads.some((t) => t.id === comment.id)) threads.push({ id: comment.id, path: null, start: null, end: null, resolved: false, comments: [comment] });
      continue;
    }
    // Opening the same round again must not repeat the answer, but "Done." in the next round is a new one.
    if (known.comments.some((c) => c.author === 'agent' && !c.sent && c.body === comment.body)) continue;
    known.comments = [...known.comments, { ...comment, id: `${comment.id}-${known.comments.length}` }];
  }
  const have = new Set(threads.map((t) => t.id));
  for (const t of agent.threads) if (!have.has(t.id)) threads.push(t);

  const review = normalizeReview(
    {
      verdict: draft?.verdict,
      summary: draft?.summary,
      viewed: Array.isArray(draft?.viewed) ? draft.viewed.filter(unchanged) : [],
      threads,
    },
    model,
  );
  // No stored verdict means the reviewer has not chosen one yet.
  if (!['approve', 'changes', 'comment'].includes(draft?.verdict)) review.verdict = null;
  return { review, parked: Object.fromEntries(parked) };
}
