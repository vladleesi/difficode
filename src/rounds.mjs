// What one review hands to the next: open threads, the agent's answers, and which files were already viewed.

import { MAX_QUOTE_TEXT, normalizeReview } from './review.mjs';

const byReviewer = (t) => t.comments.some((c) => c.author === 'you');
/** Part of a review the agent already got. */
export const isCarried = (t) => t.comments.some((c) => c.sent);
/** The agent had the last word on what it got. A comment that is not sent yet does not count. */
export const isAnswered = (t) => t.comments.filter((c) => c.sent || c.author === 'agent').at(-1)?.author === 'agent';

/** The threads of a sent review that stay open. Only resolving closes one: an approval can come with remarks. */
export function openThreads(review) {
  return review.threads
    .filter((t) => !t.resolved && byReviewer(t))
    .map((t) => ({ ...t, comments: t.comments.map((c) => ({ ...c, sent: true })) }));
}

/** True when a stored draft has words of the reviewer that are still needed: open threads, of any branch, or unsent text. */
export function hasOpenWork(draft) {
  const threads = [draft?.threads, ...Object.values(draft?.parked ?? {})].flatMap((list) => (Array.isArray(list) ? list : []));
  const needed = (t) => Array.isArray(t?.comments) && t.comments.some((c) => c.author === 'you' && !(t.resolved && c.sent));
  return Boolean(draft?.summary?.trim?.()) || threads.some(needed);
}

/** Where `wanted` stands in `rows` as one block, as the index closest to line `near`. -1 when it is gone. */
function findBlock(rows, wanted, near) {
  // A lone brace or an empty line is everywhere, so finding one says nothing.
  if (!wanted.some((s) => /[\p{L}\p{N}]/u.test(s))) return -1;
  let best = -1;
  for (let i = 0; i + wanted.length <= rows.length; i++) {
    const fits = wanted.every((s, k) => rows[i + k].s.slice(0, MAX_QUOTE_TEXT) === s && rows[i + k].line === rows[i].line + k);
    if (fits && (best < 0 || Math.abs(rows[i].line - near) < Math.abs(rows[best].line - near))) best = i;
  }
  return best;
}

/** The thread's anchors in the file as it is now, found by the code it was written on. Null when that code is gone. */
async function follow(thread, file, readNewSide) {
  const { side } = thread.end;
  const wanted = (Array.isArray(thread.quote) ? thread.quote : []).filter((r) => r.t !== (side === 'old' ? 'add' : 'del')).map((r) => r.s);
  const rows =
    side === 'new'
      ? ((await readNewSide(file.path)) ?? []).map((s, i) => ({ line: i + 1, s }))
      : (file.hunks ?? []).flatMap((h) => h.rows.filter((r) => r.t !== 'add').map((r) => ({ line: r.o, s: r.s })));
  const at = findBlock(rows, wanted, thread.end.line - wanted.length + 1);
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
 * @returns {Promise<{ review: object, parked: Record<string, object[]> }>}
 */
export async function reconcileDraft(draft, model, agent, readNewSide) {
  const byPath = new Map(model.files.map((f) => [f.path, f]));
  const hashes = draft?.hashes && typeof draft.hashes === 'object' ? draft.hashes : {};
  const unchanged = (p) => byPath.has(p) && hashes[p] === byPath.get(p).hash;
  const otherBranch = typeof draft?.branch === 'string' && draft.branch !== model.branch;
  const parked = new Map(Object.entries(draft?.parked && typeof draft.parked === 'object' ? draft.parked : {}));
  const saved = [draft?.threads, parked.get(model.branch)].flatMap((list) => (Array.isArray(list) ? list : []));
  parked.delete(model.branch);
  const threads = [];
  const left = [];
  for (const t of saved) {
    if (!t || typeof t !== 'object' || !Array.isArray(t.comments)) continue;
    // Another branch is another piece of work, unless the same files are on it. Unsent comments always stay.
    if (otherBranch && draft.threads.includes(t) && isCarried(t) && !byPath.has(t.path)) {
      left.push(t);
      continue;
    }
    if (!t.path || !t.start || !t.end || unchanged(t.path)) {
      threads.push(t);
      continue;
    }
    const place = byPath.has(t.path) ? await follow(t, byPath.get(t.path), readNewSide) : null;
    if (place) threads.push({ ...t, ...place });
    else {
      const lines = t.start.line === t.end.line ? `line ${t.end.line}` : `lines ${t.start.line}–${t.end.line}`;
      threads.push({ ...t, start: null, end: null, outdated: byPath.has(t.path) ? `${lines}, before the code changed` : t.path });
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
