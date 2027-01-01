// Command line entry: start a review session, wait for its result, or stop it.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, openSync } from 'node:fs';
import { access, appendFile, constants, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { collect, findGitDir, GitError, hasParent } from './git.mjs';
import { threadsFromNotes } from './review.mjs';
import { hasOpenWork, isAnswered, isCarried, reconcileDraft, withoutApproved } from './rounds.mjs';
import { startServer } from './server.mjs';
import { alive, openStore, RemovedError, SET_ASIDE } from './store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, '..', 'bin', 'difficode.mjs');
const UI_DIR = path.join(HERE, '..', 'ui');

/** How the user can run this command again. npx keeps its packages in a folder of this name and off the PATH. */
const COMMAND = HERE.split(path.sep).includes('_npx') ? 'npx difficode' : 'difficode';
const GUIDE = 'https://github.com/vladleesi/difficode/blob/main/docs/agents.md#sandboxes';

export const EXIT = { ok: 0, nothing: 1, usage: 2, pending: 3, noSession: 4, internal: 70, interrupted: 130 };

const HELP = `difficode — review a change in the browser and hand the review back to your agent

Usage
  difficode [<base> | <a>..<b>] [options]   Serve the review and print it once it is sent
  difficode wait [--timeout <seconds>]      Print the review of a session started with --detach
  difficode stop                            End the session running for this repository
  difficode clean                           Delete the stored review and the copies of the reviewed files

What is reviewed
  (nothing)            Working tree against HEAD, untracked files included
  <base>               Working tree against a commit or branch, e.g. main
  <a>..<b>, <a>...<b>  One commit against another; three dots start at the merge base
  --staged             Staged changes only

Options
  --summary <text|@file>  Agent's summary, shown above the diff
  --notes <file>          Agent's inline notes as JSON: [{ "path", "line", "endLine"?, "side"?, "body" }]
                          Answers to open threads can go in the same list: { "thread", "body" }
  --reply <id>=<text>     Agent's answer to an open thread, e.g. --reply t1="Done." Repeat it for each thread
  --detach                Start in the background, print the link and return
  --open                  Open the link in the default browser as well
  --format <md|json>      Format of the printed review (default md)
  --undo <seconds>        How long a submitted review can be taken back (default 10)
  --context <lines>       Unchanged lines around each change (default 3)
  --port <number>         Port on 127.0.0.1 (default 7433, another one when it is not free)
  --timeout <seconds>     wait: give up after this long (default 540, exit code 3)
  -h, --help              Show this help
  -v, --version           Show the version

Exit codes
  0 review printed    1 nothing to review    2 bad usage
  3 review still pending (wait timed out, or clean has to wait)
  4 no session, or it ended without a review
  70 an error inside difficode
  130 cancelled with Ctrl+C

The formats of --notes and --format json, and what stays the same between versions:
  https://github.com/vladleesi/difficode/blob/main/docs/format.md
`;

const OPTIONS = {
  staged: { type: 'boolean' },
  summary: { type: 'string' },
  notes: { type: 'string' },
  reply: { type: 'string', multiple: true },
  detach: { type: 'boolean' },
  open: { type: 'boolean' },
  format: { type: 'string', default: 'md' },
  undo: { type: 'string', default: '10' },
  context: { type: 'string', default: '3' },
  port: { type: 'string', default: '7433' },
  timeout: { type: 'string', default: '540' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  // Internal: marks the background process started by --detach.
  child: { type: 'string' },
};

/** Browsers refuse these ports, whatever listens there: https://fetch.spec.whatwg.org/#port-blocking */
const BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123,
  135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995,
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
const MAX_SUMMARY = 20_000;

class UsageError extends Error {}

/** The system refused something difficode cannot work without. Agents often run commands in a sandbox that does this. */
class DeniedError extends Error {}
const DENIED = new Set(['EPERM', 'EACCES', 'EROFS']);

async function allowed(work, what) {
  try {
    return await work;
  } catch (err) {
    if (!DENIED.has(err.code)) throw err;
    throw new DeniedError(`not allowed to ${what} (${err.code}).`, { cause: err });
  }
}

/** Makes the folder of the store and writes to it, because in a sandbox it can exist and still be read-only. */
async function prepare(store) {
  const trial = store.path(`.trial.${process.pid}`);
  const write = async () => {
    await mkdir(store.dir, { recursive: true });
    await writeFile(trial, '');
    await rm(trial, { force: true });
    await appendFile(store.path('server.log'), '');
  };
  await allowed(write(), `write to ${store.dir}`);
  await rescueDraft(store);
}

/** A draft can hold words of the reviewer, so one that cannot be read is not treated as if there were none. */
async function rescueDraft(store) {
  const name = await allowed(store.setAsideDamaged(), `read ${store.path('draft.json')}`);
  if (name) log(`the stored comments are damaged and could not be read. The file is kept as ${store.path(name)}.`);
}

function number(value, name, { min, max }) {
  const n = value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new UsageError(`--${name} must be a number from ${min} to ${max}, got "${value}".`);
  }
  return n;
}

const log = (line) => process.stderr.write(`difficode: ${line}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What answers on this port. Not with `fetch`, which can be told to use a proxy and refuses some ports. */
function ask(port, method, route, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers, agent: new http.Agent() }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('no answer in time'), { code: 'ETIMEDOUT' })), 1000);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
    req.end();
  });
}

/**
 * Asks a stored session whether it is still there. After a restart its pid can belong to another program, so only
 * its own answer counts. 'unknown' is a session too busy to answer in time, or one a sandbox keeps us from asking.
 */
async function probe(session) {
  if (session?.state !== 'open' || !alive(session.pid)) return 'gone';
  try {
    const answer = JSON.parse((await ask(session.port, 'GET', '/api/ping')).body);
    return answer.app === 'difficode' && answer.id === session.id ? 'open' : 'gone';
  } catch (err) {
    return err.code === 'ETIMEDOUT' || DENIED.has(err.code) ? 'unknown' : 'gone';
  }
}

/** On Windows a signal ends a process at once, also while it stores a review, so the session is asked first. */
async function end(session) {
  const token = String(session.url).split('/').at(-1);
  const answer = await ask(session.port, 'POST', '/api/stop', { 'X-Difficode-Token': token }).catch(() => null);
  if (answer?.status === 200) return;
  // A session of difficode 1.0.1 or older does not know the question.
  try {
    process.kill(session.pid, 'SIGTERM');
  } catch (err) {
    if (err.code !== 'ESRCH') throw err; // it just ended by itself
  }
}

/**
 * Ends an earlier session for this repository. Null when there is none, 'sent' when its review was already on its way,
 * and 'unknown' when it is there but does not answer. It is not ended then, because it could be another program.
 */
async function stopSession(store) {
  const session = await store.readJson('session.json');
  let there = await probe(session);
  for (let i = 0; i < 4 && there === 'unknown'; i++) {
    await sleep(100);
    there = await probe(session);
  }
  if (there !== 'open') return there === 'unknown' ? there : null;
  await end(session);
  // A large review takes a moment to be stored. The process can stay listed after its end, as in some containers.
  let now = session;
  for (let i = 0; i < 160 && alive(session.pid) && !(now?.id === session.id && now.state !== 'open'); i++) {
    await sleep(50);
    now = await store.readJson('session.json');
  }
  now = await store.readJson('session.json');
  if (now?.id === session.id && now.state === 'sent') return 'sent';
  await store.write('session.json', { ...session, state: 'stopped' });
  return 'stopped';
}

function openInBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', (err) => log(`could not open the browser (${err.message}). Open the link yourself.`));
  child.unref();
}

/**
 * Starts this command again as a background process that outlives this one. On Windows a child also
 * inherits the pipes of the shell above it, and a caller that reads those, such as an agent, would
 * wait until the review ends. Start-Process goes through the Windows shell, which passes none on.
 */
function startBackground(args, logFile) {
  if (process.platform !== 'win32') {
    const out = openSync(logFile, 'a');
    return spawn(process.execPath, [ENTRY, ...args], { detached: true, stdio: ['ignore', out, out] });
  }
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = "Start-Process -WindowStyle Hidden -FilePath $env:DIFFICODE_NODE -ArgumentList ('\"' + $env:DIFFICODE_ENTRY + '\"')";
  return spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
    windowsHide: true,
    // The arguments travel in the environment, so no shell gets to reinterpret them.
    env: {
      ...process.env,
      DIFFICODE_NODE: process.execPath,
      DIFFICODE_ENTRY: ENTRY,
      DIFFICODE_BACKGROUND: JSON.stringify({ args, logFile }),
    },
  });
}

/** The arguments of a process started by `startBackground` on Windows, whose messages go to the log. */
function backgroundArgs() {
  const raw = process.env.DIFFICODE_BACKGROUND;
  if (!raw) return null;
  delete process.env.DIFFICODE_BACKGROUND;
  const { args, logFile } = JSON.parse(raw);
  process.stderr.write = (text) => {
    appendFileSync(logFile, text);
    return true;
  };
  return args;
}

async function readAgentInput(values, model, readNewSide) {
  const withoutMark = (words) => words.replace(/^\uFEFF/, ''); // Windows programs like to start a file with one
  // Linux does not open its input by this name when the program that started difficode connected it with a socket, as Node does.
  const given = (file) => (file === '/dev/stdin' ? text(process.stdin) : readFile(file, 'utf8'));
  let summary = values.summary ?? '';
  if (summary.startsWith('@')) {
    const file = summary.slice(1);
    summary = await given(file).then(withoutMark, (err) => {
      throw new UsageError(`--summary: cannot read ${file}: ${err.message}`);
    });
  }
  let threads = [];
  let replies = [];
  // Without a file, because many agents may run difficode, but not write outside the project.
  const answers = (values.reply ?? []).map((entry) => {
    const [, thread, body] = /^\s*([^\s=]+)\s*=\s*(\S[^]*)$/.exec(entry) ?? [];
    if (!thread) throw new UsageError(`--reply must be a thread id and an answer, as in --reply t1="Done.", got "${entry}".`);
    return { thread, body };
  });
  if (values.notes || answers.length) {
    let notes = [];
    try {
      if (values.notes) notes = JSON.parse(withoutMark(await given(values.notes)));
    } catch (err) {
      throw new UsageError(`--notes: cannot read ${values.notes} as JSON: ${err.message}`);
    }
    try {
      const parsed = threadsFromNotes(Array.isArray(notes) ? [...notes, ...answers] : notes, model);
      ({ threads, replies } = parsed);
      for (const line of parsed.skipped) log(`note ${line}`);
    } catch (err) {
      throw new UsageError(`--notes: ${err.message}`);
    }
  }
  for (const t of threads) {
    if (t.end?.side !== 'new') continue;
    const lines = await readNewSide(t.path);
    if (!lines || t.end.line <= lines.length) continue;
    log(`a note on ${t.path} is for line ${t.end.line}, but the file has ${lines.length}. It is shown on the whole file.`);
    t.start = t.end = null;
  }
  summary = summary.trim();
  if (summary.length > MAX_SUMMARY) log(`--summary is longer than ${MAX_SUMMARY.toLocaleString('en-US')} characters, the rest is cut.`);
  return { summary: summary.slice(0, MAX_SUMMARY), threads, replies };
}

/** Says which threads of the last review come back, and which of them the agent has not answered. */
async function describeRound(store, { model, readNewSide, continues }, agent) {
  const draft = await store.readJson('draft.json');
  const { review, parked } = await reconcileDraft(draft, model, agent, readNewSide, { sameWork: Boolean(draft && (await continues(draft))) });
  for (const [branch, list] of Object.entries(parked)) {
    if (list.length) log(`${list.length} open ${list.length === 1 ? 'thread' : 'threads'} from ${branch} will come back when that branch is reviewed again.`);
  }
  const { threads } = review;
  for (const { thread, number: n } of agent.replies) {
    if (!threads.some((t) => t.id === thread)) log(`note #${n}: no open thread ${thread}, shown as a general note`);
  }
  const open = threads.filter((t) => isCarried(t) && !t.resolved);
  if (!open.length) return;
  const silent = open.filter((t) => !isAnswered(t)).map((t) => t.id);
  const count = `${open.length} open ${open.length === 1 ? 'thread' : 'threads'} from the last review`;
  log(silent.length ? `${count}, not answered yet: ${silent.join(', ')}. Answer with --reply.` : `${count}, all answered.`);
}

function describe(model) {
  const count = model.files.length;
  return (
    `${count} ${count === 1 ? 'file' : 'files'} changed (+${model.additions} −${model.deletions}) in ` +
    `${model.repo} on ${model.branch}, ${model.compare.from} → ${model.compare.to}`
  );
}

async function review(argv, values, positionals) {
  if (positionals.length > 1) throw new UsageError(`Expected one revision or range, got: ${positionals.join(' ')}`);
  if (!['md', 'json'].includes(values.format)) throw new UsageError('--format must be md or json.');
  const undoSeconds = number(values.undo, 'undo', { min: 0, max: 600 });
  const wantedPort = Math.round(number(values.port, 'port', { min: 0, max: 65535 }));
  const port = BLOCKED_PORTS.has(wantedPort) ? 0 : wantedPort; // as for one that is taken
  const context = Math.round(number(values.context, 'context', { min: 0, max: 200 }));

  const recollect = () => collect(process.cwd(), { staged: values.staged, target: positionals[0], context });
  const collected = await recollect();
  const { gitDir, model, readNewSide, unmerged } = collected;
  if (unmerged.length) log(`not shown, because of merge conflicts that are not resolved: ${unmerged.join(', ')}`);
  if (model.files.length === 0) {
    log(`nothing to review: no changes between ${model.compare.from} and ${model.compare.to}.`);
    if (!positionals.length && !values.staged && (await hasParent(process.cwd()))) {
      log(`to look at the last commit, run \`${COMMAND} HEAD~1${values.detach ? ' --detach' : ''}\`.`);
    }
    return EXIT.nothing;
  }
  const store = openStore(gitDir);
  // The background process gets what this one read, because a pipe can be read only once.
  const handed = (nonce) => `agent-${nonce}.json`;
  const agent = (values.child && (await store.readJson(handed(values.child)))) || (await readAgentInput(values, model, readNewSide));
  await prepare(store);
  if (values.child) await store.remove(handed(values.child));
  const earlier = await store.readJson('session.json');
  const replaces = (await probe(earlier)) === 'open';
  const sayReplaced = (session) => {
    if (session.sentBefore) log(`the review that was open was sent at the last moment. Read it in ${store.path('review.md')} before you go on.`);
    else if (replaces) log('this replaces the review that was open. Its link no longer works.');
  };

  if (values.detach) {
    const nonce = randomBytes(6).toString('hex');
    const { size: logged } = await stat(store.path('server.log'));
    const args = argv.filter((a) => a !== '--detach');
    await store.write(handed(nonce), agent);
    const startedAt = new Date().toISOString();
    const child = startBackground([`--child=${nonce}`, ...args], store.path('server.log'));
    child.on('error', (err) => log(`could not start the background session: ${err.message}`));
    child.unref();
    for (let i = 0; i < 300; i++) {
      await sleep(50);
      const session = await store.readJson('session.json');
      if (session?.nonce === nonce) {
        log(describe(model));
        sayReplaced(session);
        await describeRound(store, collected, agent);
        process.stdout.write(`${session.url}\n`);
        log(`give this link to the reviewer, then run \`${COMMAND} wait\` for the review.`);
        return EXIT.ok;
      }
      // On Windows the starter exits with 0 as soon as the session is running.
      if (child.exitCode !== null && (child.exitCode !== 0 || process.platform !== 'win32')) break;
    }
    const reason = (await readFile(store.path('server.log'))).subarray(logged).toString().trim();
    if (reason) process.stderr.write(`${reason}\n`);
    await store.remove(handed(nonce));
    await markFailed(store, earlier);
    const other = await store.readJson('session.json');
    if (other?.state === 'open' && other.startedAt > startedAt) {
      log(`another review was started here at the same time and replaced this one: ${other.url}`);
      return EXIT.noSession;
    }
    log(`the background session did not start. See ${store.path('server.log')}.`);
    return EXIT.noSession;
  }

  const { base, continues, rebasing } = collected;
  const options = { model, readNewSide, base, continues, rebasing, recollect, context, agent, store, uiDir: UI_DIR, port, undoSeconds, command: COMMAND };
  let interrupted = false;
  // Two starts at the same time would each leave a server, and only one of them could be found again.
  const starting = store.alone(async () => {
    const before = await stopSession(store);
    if (before === 'unknown') log('an earlier review does not answer and could not be ended. Its link may still work, but only the new one counts.');
    const started = await allowed(startServer(options), 'open a port on 127.0.0.1');
    process.once('SIGINT', () => {
      interrupted = true;
      started.close();
    });
    process.once('SIGTERM', () => started.close());
    const entry = {
      id: started.id,
      nonce: values.child ?? null,
      pid: process.pid,
      port: started.port,
      url: started.url,
      state: 'open',
      startedAt: new Date().toISOString(),
      ...(before === 'sent' ? { sentBefore: true } : {}),
    };
    // Without this file nobody finds the server, so it must not stay.
    await store.write('session.json', entry).catch((err) => started.close().then(() => Promise.reject(err)));
    return { server: started, session: entry };
  });
  const { server, session } = await starting.catch((err) => markFailed(store, earlier).then(() => Promise.reject(err)));
  const note = (change) =>
    store.write('session.json', { ...session, ...change }).catch((err) => (err instanceof RemovedError ? null : Promise.reject(err)));

  if (!values.child) {
    log(describe(model));
    sayReplaced(session);
    await describeRound(store, collected, agent);
    log(`review at ${server.url}`);
    log('waiting for the review. Ctrl+C cancels.');
  }
  if (values.open) openInBrowser(server.url);

  const outcome = await Promise.race([server.sent, server.closed.then(() => null)]);
  if (!outcome) {
    await note({ state: 'stopped' });
    if (!values.child) log(interrupted ? 'cancelled, no review was sent.' : 'session ended without a review.');
    return interrupted ? EXIT.interrupted : EXIT.noSession;
  }
  // Printed first: the review is worth more than the note that it was sent.
  if (!values.child) {
    process.stdout.write(values.format === 'json' ? `${JSON.stringify(outcome.result, null, 2)}\n` : outcome.markdown);
  }
  await note({ state: 'sent', sentAt: new Date().toISOString() });
  await server.closed;
  return EXIT.ok;
}

/** Without this, `difficode wait` would take the review before a failed start for the new one. */
async function markFailed(store, earlier) {
  const session = await store.readJson('session.json');
  if (session?.state === 'sent' && session.id === earlier?.id) await store.write('session.json', { ...session, state: 'failed' }).catch(() => {});
}

function ago(time) {
  const minutes = Math.floor((Date.now() - Date.parse(time)) / 60_000);
  if (minutes < 1) return 'less than a minute ago';
  const [count, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

async function printStored(store, format) {
  const name = format === 'json' ? 'review.json' : 'review.md';
  const body = await store.readText(name);
  if (body === null) {
    log(`the session reports a sent review, but ${store.path(name)} is missing.`);
    return EXIT.noSession;
  }
  process.stdout.write(body.endsWith('\n') ? body : `${body}\n`);
  return EXIT.ok;
}

async function wait(values) {
  if (!['md', 'json'].includes(values.format)) throw new UsageError('--format must be md or json.');
  const timeout = number(values.timeout, 'timeout', { min: 0, max: 86_400 });
  const store = openStore(await findGitDir(process.cwd()));
  const deadline = Date.now() + timeout * 1000;
  let url = '';
  const first = await store.readJson('session.json');
  const lost = (await probe(first)) === 'gone';
  for (;;) {
    const session = await store.readJson('session.json');
    if (!session) {
      log(`no review session in this repository. Start one with \`${COMMAND} --detach\`.`);
      return EXIT.noSession;
    }
    url = session.url;
    if (session.state === 'sent') {
      // Where a sandbox forbids to write, a failed start leaves no mark, so the age has to tell.
      if (first?.state === 'sent' && Date.parse(session.sentAt)) log(`this review was sent ${ago(session.sentAt)}.`);
      return printStored(store, values.format);
    }
    if (session.state === 'failed') {
      log(`the last start failed, so there is no new review. The one before it is in ${store.path('review.md')}.`);
      return EXIT.noSession;
    }
    if (session.state === 'stopped' || !alive(session.pid) || (lost && session.id === first?.id)) {
      // Another start ends this session before it is there itself. The second look is for one that got done in between.
      const starting = await store.starting();
      const now = await store.readJson('session.json');
      if (starting || now?.id !== session.id || now.state !== session.state) {
        if (Date.now() >= deadline) break;
        await sleep(starting ? 50 : 0);
        continue;
      }
      log(`the session ended without a review. Start a new one with \`${COMMAND} --detach\`.`);
      return EXIT.noSession;
    }
    if (Date.now() >= deadline) break;
    await sleep(400);
  }
  log(`no review yet. The reviewer's link is ${url}`);
  log(`run \`${COMMAND} wait\` again to keep waiting.`);
  return EXIT.pending;
}

async function stop() {
  const store = openStore(await findGitDir(process.cwd()));
  const stopped = await stopSession(store);
  if (stopped === 'unknown') {
    log('a review is open, but it does not answer. Try again in a moment.');
    return EXIT.pending;
  }
  if (stopped === 'sent') log(`the review was already on its way and has been sent. Run \`${COMMAND} wait\` to read it.`);
  else log(stopped ? 'session stopped.' : 'no session is running for this repository.');
  return stopped ? EXIT.ok : EXIT.noSession;
}

/** Deletes what difficode stored for this repository. What the reviewer wrote stays, unless it was resolved or approved. */
async function clean() {
  const store = openStore(await findGitDir(process.cwd()));
  const session = await store.readJson('session.json');
  if ((await probe(session)) !== 'gone') {
    log(`a review is still open at ${session.url}`);
    log(`nothing was deleted. Wait for the review, or end it with \`${COMMAND} stop\`.`);
    return EXIT.pending;
  }
  // Asked first, because deleting tries again for a long time.
  const ask = access(store.dir, constants.W_OK).catch((err) => err.code !== 'ENOENT' && Promise.reject(err));
  await allowed(ask, `delete files in ${store.dir}`);
  await rescueDraft(store);
  const damaged = (await store.names()).filter((name) => SET_ASIDE.test(name));
  const { draft, dropped } = withoutApproved(await store.readJson('draft.json'));
  const open = hasOpenWork(draft);
  if (open && dropped) await allowed(store.write('draft.json', draft), `write files in ${store.dir}`);
  const keep = [...damaged, ...(open ? ['draft.json'] : [])];
  const deleted = await allowed(store.clear(keep), `delete files in ${store.dir}`);
  if (deleted) log(`deleted the stored review and file copies in ${store.dir}.`);
  else if (!keep.length) log('nothing to delete.');
  if (deleted) log('your own files are untouched. The next review shows its whole change, not only what is new.');
  if (dropped) log(`closed ${dropped} open ${dropped === 1 ? 'thread' : 'threads'} of an approved review.`);
  if (damaged.length) log(`kept ${damaged.join(', ')} in ${store.dir}: damaged comments of an earlier review. Delete it yourself if you do not need them.`);
  if (open) log('kept draft.json: it has open threads or an unsent review. They come back in the next review.');
  return EXIT.ok;
}

/** What systems call it when the other end of a pipe or socket is gone. */
const READER_GONE = new Set(['EPIPE', 'ENOTCONN', 'ECONNRESET', 'EOF']);

export async function main(commandLine) {
  const argv = backgroundArgs() ?? commandLine;
  // Whoever reads the output may stop early, as `head` does. That is no error.
  process.stdout.on('error', (err) => {
    if (!READER_GONE.has(err.code)) throw err;
  });
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
    } catch (err) {
      throw new UsageError(err.message);
    }
    const { values, positionals } = parsed;
    if (values.help) {
      process.stdout.write(HELP);
      return EXIT.ok;
    }
    if (values.version) {
      const pkg = JSON.parse(await readFile(path.join(HERE, '..', 'package.json'), 'utf8'));
      process.stdout.write(`${pkg.version}\n`);
      return EXIT.ok;
    }
    if (positionals[0] === 'wait' && positionals.length === 1) return await wait(values);
    if (positionals[0] === 'stop' && positionals.length === 1) return await stop();
    if (positionals[0] === 'clean' && positionals.length === 1) return await clean();
    return await review(argv, values, positionals);
  } catch (err) {
    if (err instanceof UsageError) {
      log(err.message);
      log(`run \`${COMMAND} --help\` for usage.`);
      return EXIT.usage;
    }
    if (err instanceof GitError) {
      log(err.message);
      return EXIT.usage;
    }
    if (err instanceof DeniedError) {
      log(err.message);
      log(`if a sandbox runs this command, allow \`${COMMAND}\` to run outside of it: ${GUIDE}`);
      return EXIT.internal;
    }
    throw err;
  }
}
