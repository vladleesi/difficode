// Validates what the page sends and renders the submitted review for the agent.

import { createHash } from 'node:crypto';

const VERDICTS = { approve: 'approved', changes: 'changes requested', comment: 'comments only' };
const MAX_BODY = 20_000;
const MAX_THREADS = 2_000;
const MAX_COMMENTS = 200;
const MAX_QUOTE_ROWS = 40;
export const MAX_QUOTE_TEXT = 2_000;

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const id = (value) => (typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : null);

function anchor(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.side !== 'old' && value.side !== 'new') return null;
  if (!Number.isInteger(value.line) || value.line < 1) return null;
  return { side: value.side, line: value.line };
}

function quoteRows(value) {
  if (!Array.isArray(value)) return [];
  const rows = [];
  for (const row of value.slice(0, MAX_QUOTE_ROWS)) {
    if (!row || !['ctx', 'add', 'del'].includes(row.t)) continue;
    rows.push({ t: row.t, s: text(row.s, MAX_QUOTE_TEXT) });
  }
  return rows;
}

/**
 * Keeps only well-formed data and paths that belong to this diff. Unknown fields are dropped.
 * A thread whose file left the diff keeps its comments as a general thread instead of vanishing.
 */
export function normalizeReview(input, model) {
  const paths = new Set(model.files.map((f) => f.path));
  const source = input && typeof input === 'object' ? input : {};
  const threads = [];
  const seen = new Set();
  for (const raw of Array.isArray(source.threads) ? source.threads.slice(0, MAX_THREADS) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const threadId = id(raw.id);
    if (!threadId || seen.has(threadId)) continue;
    const comments = [];
    for (const c of Array.isArray(raw.comments) ? raw.comments.slice(0, MAX_COMMENTS) : []) {
      const body = text(c?.body, MAX_BODY).trim();
      const commentId = id(c?.id);
      if (!body || !commentId) continue;
      comments.push({
        id: commentId,
        author: c.author === 'agent' ? 'agent' : 'you',
        body,
        at: Number.isFinite(c.at) ? c.at : 0,
        ...(c.sent === true ? { sent: true } : {}), // the agent got it with an earlier review
      });
    }
    if (comments.length === 0) continue;
    seen.add(threadId);
    const known = typeof raw.path === 'string' && paths.has(raw.path);
    const start = known ? anchor(raw.start) : null;
    const end = known ? anchor(raw.end) : null;
    const thread = {
      id: threadId,
      path: known ? raw.path : null,
      start: start && end ? start : null,
      end: start && end ? end : null,
      resolved: raw.resolved === true,
      quote: [],
      comments,
    };
    const outdated = text(raw.outdated, 300) || (!known && typeof raw.path === 'string' ? raw.path.slice(0, 300) : '');
    if (outdated) thread.outdated = outdated;
    // Without its place, the code is what tells the reader what the thread was about.
    if (thread.start || outdated) thread.quote = quoteRows(raw.quote);
    threads.push(thread);
  }
  return {
    verdict: Object.hasOwn(VERDICTS, source.verdict) ? source.verdict : 'comment',
    summary: text(source.summary, MAX_BODY),
    viewed: Array.isArray(source.viewed) ? [...new Set(source.viewed.filter((p) => paths.has(p)))] : [],
    threads,
  };
}

/** Turns the agent's `--notes` into threads the reviewer can answer, and into replies to threads that are open. */
export function threadsFromNotes(notes, model) {
  if (!Array.isArray(notes)) throw new TypeError('Notes must be a JSON array of { path, line, body }.');
  const paths = new Set(model.files.map((f) => f.path));
  const threads = [];
  const replies = [];
  const skipped = [];
  notes.forEach((note, index) => {
    const body = text(note?.body, MAX_BODY).trim();
    if (!body) return skipped.push(`#${index + 1}: no body`);
    if (note.thread !== undefined) {
      const thread = id(note.thread);
      if (!thread) return skipped.push(`#${index + 1}: "thread" is not a thread id`);
      // The same answer keeps its id, so opening the review again does not repeat it.
      const key = createHash('sha1').update(JSON.stringify([thread, body])).digest('hex').slice(0, 12);
      return replies.push({ thread, number: index + 1, comment: { id: `reply-${key}`, author: 'agent', body, at: 0 } });
    }
    // The id follows the note's content, so a reply saved in a draft never attaches to a different note.
    const key = createHash('sha1').update(JSON.stringify([note.path, note.side, note.line, note.endLine, body]));
    const threadId = `agent-${key.digest('hex').slice(0, 12)}`;
    const thread = {
      id: threadId,
      path: null,
      start: null,
      end: null,
      resolved: false,
      quote: [],
      comments: [{ id: `${threadId}-1`, author: 'agent', body, at: 0 }],
    };
    if (typeof note.path === 'string' && paths.has(note.path)) {
      thread.path = note.path;
      const side = note.side === 'old' ? 'old' : 'new';
      const first = anchor({ side, line: note.line });
      const last = anchor({ side, line: note.endLine ?? note.line });
      if (first && last && last.line >= first.line) {
        thread.start = first;
        thread.end = last;
      }
    } else if (note.path !== undefined) {
      thread.outdated = String(note.path).slice(0, 300);
      skipped.push(`#${index + 1}: ${thread.outdated} is not in this diff, shown as a general note`);
    }
    threads.push(thread);
  });
  return { threads, replies, skipped };
}

function where(thread) {
  if (!thread.path) return thread.outdated ? `General (was on \`${thread.outdated}\`)` : 'General';
  if (!thread.start) {
    return `\`${thread.path}\`${thread.outdated ? ` (was on ${thread.outdated})` : ''}`;
  }
  const { start, end } = thread;
  const side = start.side === 'old' && end.side === 'old' ? ' of the old file' : '';
  const lines = start.line === end.line && start.side === end.side ? `line ${end.line}` : `lines ${start.line}–${end.line}`;
  return `\`${thread.path}\` ${lines}${side}`;
}

const SIGN = { added: '+', removed: '-', context: ' ' };

function fence(rows) {
  const body = rows.map((r) => SIGN[r.type] + r.text).join('\n');
  // A fence longer than any backtick run inside the quoted code cannot be closed early.
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}diff\n${body}\n${ticks}`;
}

function threadBlock(thread, number) {
  const out = [`### ${number}. ${where(thread)}`, ''];
  const earlier = thread.comments.some((c) => c.sentBefore);
  if (!thread.resolved) out.push(`Thread \`${thread.id}\`${earlier ? ', still open from an earlier review' : ''}`, '');
  if (thread.quote.length) out.push(fence(thread.quote), '');
  for (const c of thread.comments) {
    const who = c.author === 'agent' ? 'Agent' : 'Reviewer';
    out.push(`- **${who}${earlier && !c.sentBefore ? ' (new)' : ''}:** ${c.body.replace(/\n/g, '\n  ')}`);
  }
  out.push('');
  return out;
}

/** Raised only when a field is removed or changes its meaning. New fields may come at any time. */
export const FORMAT_VERSION = 1;
const ROW = { add: 'added', del: 'removed', ctx: 'context' };

/** A thread as `docs/format.md` describes it. The names inside difficode can change, these cannot. */
function publicThread(t) {
  return {
    id: t.id,
    path: t.path,
    start: t.start,
    end: t.end,
    outdated: t.outdated ?? null,
    resolved: t.resolved,
    quote: t.quote.map((row) => ({ type: ROW[row.t], text: row.s })),
    comments: t.comments.map((c) => ({
      id: c.id,
      author: c.author === 'agent' ? 'agent' : 'reviewer',
      body: c.body,
      at: c.at > 0 && c.at <= 8.64e15 ? new Date(c.at).toISOString() : null,
      sentBefore: c.sent === true,
    })),
  };
}

/** The structured result: what `--format json` prints and what is saved as review.json. See docs/format.md. */
export function buildResult(review, model) {
  const viewed = new Set(review.viewed);
  const answered = review.threads.filter((t) => t.comments.some((c) => c.author === 'you'));
  return {
    formatVersion: FORMAT_VERSION,
    verdict: review.verdict,
    summary: review.summary.trim(),
    repo: model.repo,
    branch: model.branch,
    compare: { from: model.compare.from, to: model.compare.to },
    files: {
      total: model.files.length,
      additions: model.additions,
      deletions: model.deletions,
      notViewed: model.files.filter((f) => !viewed.has(f.path)).map((f) => f.path),
    },
    threads: answered.map(publicThread),
    unansweredAgentNotes: review.threads.length - answered.length,
  };
}

/** The review as Markdown, written for the agent that will act on it. `command` is how it can run difficode. */
export function formatMarkdown(result, command = 'difficode') {
  const { files } = result;
  const out = [`# Code review: ${VERDICTS[result.verdict]}`, ''];
  out.push(
    `${result.repo} · ${result.branch} · ${result.compare.from} → ${result.compare.to} · ` +
      `${files.total} ${files.total === 1 ? 'file' : 'files'} (+${files.additions} −${files.deletions})`,
  );
  if (files.notViewed.length === 0) out.push('The reviewer viewed every file.');
  else {
    out.push(
      `The reviewer viewed ${files.total - files.notViewed.length} of ${files.total} files. Not viewed: ` +
        files.notViewed.map((p) => `\`${p}\``).join(', '),
    );
  }
  out.push('');
  if (result.summary) out.push('## Summary', '', result.summary, '');

  const open = result.threads.filter((t) => !t.resolved);
  const resolved = result.threads.filter((t) => t.resolved);
  if (open.length) {
    out.push(`## Open threads (${open.length})`, '');
    open.forEach((t, i) => out.push(...threadBlock(t, i + 1)));
  }
  if (result.unansweredAgentNotes > 0) {
    const count = result.unansweredAgentNotes;
    out.push(`${count === 1 ? '1 of your notes' : `${count} of your notes`} got no reply and will not come back. Ask again if you still need an answer.`, '');
  }
  if (resolved.length) {
    out.push(`## Resolved threads (${resolved.length})`, '', 'The reviewer marked these as settled. No action needed.', '');
    resolved.forEach((t, i) => out.push(...threadBlock(t, i + 1)));
  }
  if (!open.length && !resolved.length && !result.summary) out.push('No comments.', '');
  if (result.verdict === 'approve') {
    // Commits end a review of uncommitted changes. A review of a branch goes on until the merge.
    const { from, to } = result.compare;
    const uncommitted = ['HEAD', 'empty tree'].includes(from) && ['working tree', 'staged changes'].includes(to);
    const [end, done] = uncommitted ? ['commit', 'committed'] : ['merge', 'merged'];
    out.push(`## Until the ${end}`, '');
    if (open.length) {
      out.push(
        'The open threads do not block the approval and need no review of their own. Answer them in your message. They',
        'come back in the next review.',
        '',
      );
    }
    out.push(
      `If you change anything before the ${end}, open another review. The reviewer can then look at the new changes only.`,
      '',
      `Once the work is ${done}, and not before, run \`${command} clean\`. It deletes the stored review and difficode's`,
      `copies of the reviewed files, never the files of the project.${open.length ? ' Open threads are kept.' : ''}`,
      '',
    );
  } else if (open.length) {
    out.push(
      '## Next round',
      '',
      'Open threads come back to the reviewer. Answer each one with what you did, or why not: write',
      '`[{ "thread": "<id>", "body": "<answer>" }]` to a JSON file outside the repository and open the next review',
      'with `--notes <file>`.',
      '',
    );
  }
  return out.join('\n').replace(/\n+$/, '\n');
}
