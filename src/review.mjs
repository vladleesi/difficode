// Validates what the page sends and renders the submitted review for the agent.

import { createHash } from 'node:crypto';

const VERDICTS = { approve: 'approved', changes: 'changes requested', comment: 'comments only' };
const MAX_BODY = 20_000;
const MAX_THREADS = 2_000;
const MAX_COMMENTS = 200;
export const MAX_QUOTE_ROWS = 40;
export const MAX_QUOTE_TEXT = 2_000;

const BREAKS = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };
/** A name from the repository as inline code. It can hold line breaks and backticks, and must not pass for a part of the review. */
function code(name) {
  const plain = String(name).replace(/[\p{Cc}\u2028\u2029]/gu, (c) => BREAKS[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const ticks = '`'.repeat(Math.max(0, ...[...plain.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  const pad = plain.startsWith('`') || plain.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${plain}${pad}${ticks}`;
}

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

/** Why a review is too large to be kept whole, or null. Said to the reviewer, because cutting it would lose words. */
export function overLimit(input) {
  const limit = `${MAX_BODY.toLocaleString('en-US')} characters`;
  const long = (value) => typeof value === 'string' && value.trim().length > MAX_BODY;
  if (long(input?.summary)) return `The summary is longer than ${limit}. Shorten it.`;
  const threads = Array.isArray(input?.threads) ? input.threads : [];
  if (threads.length > MAX_THREADS) return `There are more than ${MAX_THREADS} threads.`;
  for (const t of threads) {
    const comments = Array.isArray(t?.comments) ? t.comments : [];
    const place = typeof t?.path === 'string' ? ` on ${t.path}` : '';
    if (comments.length > MAX_COMMENTS) return `A thread${place} has more than ${MAX_COMMENTS} comments.`;
    if (comments.some((c) => long(c?.body))) return `A comment${place} is longer than ${limit}. Shorten it, or split it in two.`;
  }
  return null;
}

/** Where a thread is, in words. A range can start on a removed line and end on an added one. */
export function linesOf({ start, end }) {
  if (start.side !== end.side) return `${start.side} line ${start.line} to ${end.side} line ${end.line}`;
  return start.line === end.line ? `line ${end.line}` : `lines ${start.line}–${end.line}`;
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
      const body = text(typeof c?.body === 'string' ? c.body.trim() : '', MAX_BODY);
      const commentId = id(c?.id);
      if (!body || !commentId) continue;
      comments.push({
        id: commentId,
        author: c.author === 'agent' ? 'agent' : 'you',
        body,
        at: Number.isFinite(c.at) ? c.at : 0,
        ...(c.sent === true ? { sent: true } : {}), // the agent got it with an earlier review
        ...(c.sent === true && c.approved === true ? { approved: true } : {}), // and that review was an approval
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
    summary: text(typeof source.summary === 'string' ? source.summary.trimEnd() : '', MAX_BODY),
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
  notes.forEach((entry, index) => {
    // Agents often write null for a field they do not use.
    let note = Object.fromEntries(Object.entries(entry ?? {}).filter(([, value]) => value !== null));
    const say = (what) => skipped.push(`#${index + 1}: ${what}`);
    const whole = typeof note.body === 'string' ? note.body.trim() : '';
    const body = text(whole, MAX_BODY);
    if (!body) return say('no body');
    if (whole.length > MAX_BODY) say(`longer than ${MAX_BODY.toLocaleString('en-US')} characters, the rest is cut`);
    if (note.thread !== undefined && !id(note.thread)) {
      say('"thread" is not a thread id, shown as a general note');
      note = { body };
    }
    if (note.thread !== undefined) {
      const thread = id(note.thread);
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
      } else if (note.line !== undefined || note.endLine !== undefined) say(`its lines are no lines of a file, shown on the whole of ${note.path}`);
    } else if (note.path !== undefined) {
      thread.outdated = String(note.path).slice(0, 300);
      say(`${thread.outdated} is not in this diff, shown as a general note`);
    }
    threads.push(thread);
  });
  return { threads, replies, skipped };
}

function where(thread) {
  if (!thread.path) return thread.outdated ? `General (was on ${code(thread.outdated)})` : 'General';
  if (!thread.start) {
    return `${code(thread.path)}${thread.outdated ? ` (was on ${thread.outdated})` : ''}`;
  }
  const { start, end } = thread;
  const side = start.side === 'old' && end.side === 'old' ? ' of the old file' : '';
  return `${code(thread.path)} ${linesOf(thread)}${side}`;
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
        files.notViewed.map(code).join(', '),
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
        'The open threads do not block the approval and need no review of their own. Answer each one in your message.',
        `Until the ${end}, they come back in the next review.`,
        '',
      );
    }
    out.push(
      `If you change anything before the ${end}, open another review. The reviewer can then look at the new changes only.`,
      '',
      `Once the work is ${done}, and not before, run \`${command} clean\`. It deletes the stored review and difficode's`,
      `copies of the reviewed files, never the files of the project.${open.length ? ' It also closes these open threads.' : ''}`,
      '',
    );
  } else if (open.length) {
    out.push(
      '## Next round',
      '',
      'Open threads come back to the reviewer. Open the next review with an answer to each one: what you did, or why not.',
      `Add \`--reply ${open[0].id}="<answer>"\` for every thread, without backticks or \`$\` in the answer.`,
      '',
    );
  }
  return out.join('\n').replace(/\n+$/, '\n');
}
