// Command line entry: start a review session, wait for its result, or stop it.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, openSync } from 'node:fs';
import { access, appendFile, constants, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { collect, findGitDir, GitError, hasParent } from './git.mjs';
import { threadsFromNotes } from './review.mjs';
import { hasOpenWork, isAnswered, isCarried, reconcileDraft } from './rounds.mjs';
import { startServer } from './server.mjs';
import { openStore } from './store.mjs';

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
                          Answers to open threads go in the same list: { "thread", "body" }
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
  const log = store.path('server.log');
  await allowed(mkdir(store.dir, { recursive: true }).then(() => appendFile(log, '')), `write to ${store.dir}`);
}

function number(value, name, { min, max }) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new UsageError(`--${name} must be a number from ${min} to ${max}, got "${value}".`);
  }
  return n;
}

const log = (line) => process.stderr.write(`difficode: ${line}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * Asks a stored session whether it is still there. After a restart its pid can belong to another program, so only
 * its own answer counts. 'unknown' is a session too busy to answer in time, or one a sandbox keeps us from asking.
 */
async function probe(session) {
  if (session?.state !== 'open' || !alive(session.pid)) return 'gone';
  try {
    const res = await fetch(`http://127.0.0.1:${session.port}/api/ping`, { signal: AbortSignal.timeout(1000) });
    const ping = await res.json();
    return ping.app === 'difficode' && ping.id === session.id ? 'open' : 'gone';
  } catch (err) {
    return err.name === 'TimeoutError' || DENIED.has(err.cause?.code) ? 'unknown' : 'gone';
  }
}

/** Ends an earlier session for this repository. */
async function stopSession(store) {
  const session = await store.readJson('session.json');
  if ((await probe(session)) !== 'open') return false;
  process.kill(session.pid, 'SIGTERM');
  for (let i = 0; i < 40 && alive(session.pid); i++) await sleep(50);
  await store.write('session.json', { ...session, state: 'stopped' });
  return true;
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

async function readAgentInput(values, model) {
  let summary = values.summary ?? '';
  if (summary.startsWith('@')) {
    const file = summary.slice(1);
    summary = await readFile(file, 'utf8').catch((err) => {
      throw new UsageError(`--summary: cannot read ${file}: ${err.message}`);
    });
  }
  let threads = [];
  let replies = [];
  if (values.notes) {
    let notes;
    try {
      notes = JSON.parse(await readFile(values.notes, 'utf8'));
    } catch (err) {
      throw new UsageError(`--notes: cannot read ${values.notes} as JSON: ${err.message}`);
    }
    try {
      const parsed = threadsFromNotes(notes, model);
      ({ threads, replies } = parsed);
      for (const line of parsed.skipped) log(`note ${line}`);
    } catch (err) {
      throw new UsageError(`--notes: ${err.message}`);
    }
  }
  return { summary: summary.trim().slice(0, 20_000), threads, replies };
}

/** Says which threads of the last review come back, and which of them the agent has not answered. */
async function describeRound(store, model, agent, readNewSide) {
  const { review } = await reconcileDraft(await store.readJson('draft.json'), model, agent, readNewSide);
  const { threads } = review;
  for (const { thread, number: n } of agent.replies) {
    if (!threads.some((t) => t.id === thread)) log(`note #${n}: no open thread ${thread}, shown as a general note`);
  }
  const open = threads.filter((t) => isCarried(t) && !t.resolved);
  if (!open.length) return;
  const silent = open.filter((t) => !isAnswered(t)).map((t) => t.id);
  const count = `${open.length} open ${open.length === 1 ? 'thread' : 'threads'} from the last review`;
  log(silent.length ? `${count}, not answered yet: ${silent.join(', ')}. Answer with --notes.` : `${count}, all answered.`);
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
  const port = Math.round(number(values.port, 'port', { min: 0, max: 65535 }));
  const context = Math.round(number(values.context, 'context', { min: 0, max: 200 }));

  const recollect = () => collect(process.cwd(), { staged: values.staged, target: positionals[0], context });
  const { gitDir, model, readNewSide, rebasing } = await recollect();
  if (model.files.length === 0) {
    log(`nothing to review: no changes between ${model.compare.from} and ${model.compare.to}.`);
    if (!positionals.length && !values.staged && (await hasParent(process.cwd()))) {
      log(`to look at the last commit, run \`${COMMAND} HEAD~1${values.detach ? ' --detach' : ''}\`.`);
    }
    return EXIT.nothing;
  }
  const agent = await readAgentInput(values, model);
  const store = openStore(gitDir);
  await prepare(store);
  const replaces = (await probe(await store.readJson('session.json'))) === 'open';
  const sayReplaced = () => replaces && log('this replaces the review that was open. Its link no longer works.');

  if (values.detach) {
    const nonce = randomBytes(6).toString('hex');
    const { size: logged } = await stat(store.path('server.log'));
    const args = argv.filter((a) => a !== '--detach');
    const child = startBackground([...args, `--child=${nonce}`], store.path('server.log'));
    child.on('error', (err) => log(`could not start the background session: ${err.message}`));
    child.unref();
    for (let i = 0; i < 300; i++) {
      await sleep(50);
      const session = await store.readJson('session.json');
      if (session?.nonce === nonce) {
        log(describe(model));
        sayReplaced();
        await describeRound(store, model, agent, readNewSide);
        process.stdout.write(`${session.url}\n`);
        log(`give this link to the reviewer, then run \`${COMMAND} wait\` for the review.`);
        return EXIT.ok;
      }
      // On Windows the starter exits with 0 as soon as the session is running.
      if (child.exitCode !== null && (child.exitCode !== 0 || process.platform !== 'win32')) break;
    }
    const reason = (await readFile(store.path('server.log'))).subarray(logged).toString().trim();
    if (reason) process.stderr.write(`${reason}\n`);
    log(`the background session did not start. See ${store.path('server.log')}.`);
    return EXIT.noSession;
  }

  await stopSession(store);
  const options = { model, readNewSide, rebasing, recollect, context, agent, store, uiDir: UI_DIR, port, undoSeconds, command: COMMAND };
  const server = await allowed(startServer(options), 'open a port on 127.0.0.1');
  const session = {
    id: server.id,
    nonce: values.child ?? null,
    pid: process.pid,
    port: server.port,
    url: server.url,
    state: 'open',
    startedAt: new Date().toISOString(),
  };
  await store.write('session.json', session);

  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
    server.close();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  if (!values.child) {
    log(describe(model));
    sayReplaced();
    await describeRound(store, model, agent, readNewSide);
    log(`review at ${server.url}`);
    log('waiting for the review. Ctrl+C cancels.');
  }
  if (values.open) openInBrowser(server.url);

  const outcome = await Promise.race([server.sent, server.closed.then(() => null)]);
  if (!outcome) {
    await store.write('session.json', { ...session, state: 'stopped' });
    if (!values.child) log(interrupted ? 'cancelled, no review was sent.' : 'session ended without a review.');
    return interrupted ? EXIT.interrupted : EXIT.noSession;
  }
  await store.write('session.json', { ...session, state: 'sent', sentAt: new Date().toISOString() });
  if (!values.child) {
    process.stdout.write(values.format === 'json' ? `${JSON.stringify(outcome.result, null, 2)}\n` : outcome.markdown);
  }
  await server.closed;
  return EXIT.ok;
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
    if (session.state === 'sent') return printStored(store, values.format);
    if (session.state === 'stopped' || !alive(session.pid) || (lost && session.id === first?.id)) {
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
  log(stopped ? 'session stopped.' : 'no session is running for this repository.');
  return stopped ? EXIT.ok : EXIT.noSession;
}

/** Deletes what difficode stored for this repository. What the reviewer wrote and nobody settled stays. */
async function clean() {
  const store = openStore(await findGitDir(process.cwd()));
  const session = await store.readJson('session.json');
  if ((await probe(session)) !== 'gone') {
    log(`a review is still open at ${session.url}`);
    log(`nothing was deleted. Wait for the review, or end it with \`${COMMAND} stop\`.`);
    return EXIT.pending;
  }
  const keep = hasOpenWork(await store.readJson('draft.json')) ? ['draft.json'] : [];
  // Asked first, because deleting tries again for a long time.
  const ask = access(store.dir, constants.W_OK).catch((err) => err.code !== 'ENOENT' && Promise.reject(err));
  const deleted = await allowed(ask.then(() => store.clear(keep)), `delete files in ${store.dir}`);
  if (deleted) log(`deleted the stored review and file copies in ${store.dir}.`);
  else if (!keep.length) log('nothing to delete.');
  if (deleted) log('your own files are untouched. The next review shows its whole change, not only what is new.');
  if (keep.length) log('kept draft.json: it has open threads or an unsent review. They come back in the next review.');
  return EXIT.ok;
}

export async function main(commandLine) {
  const argv = backgroundArgs() ?? commandLine;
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
