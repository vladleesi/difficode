// Installs the packed package the way a user does and runs it by name from each shell on this system.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WINDOWS = process.platform === 'win32';
const SHELLS = WINDOWS
  ? [
      ['cmd.exe', '/d', '/s', '/c'],
      ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command'],
    ]
  : ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((shell) => existsSync(shell)).map((shell) => [shell, '-c']);

/** npm's own script, because Windows cannot start npm.cmd without a shell. */
function npmCommand() {
  const beside = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const script = process.env.npm_execpath ?? (WINDOWS ? beside : null);
  return script ? [process.execPath, script] : ['npm'];
}

test('a global install puts a working difficode on PATH for every shell', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-install-'));
  try {
    const run = ([cmd, ...args], options) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
    const npm = (...args) =>
      run([...npmCommand(), ...args, '--cache', path.join(tmp, 'cache'), '--offline', '--no-audit', '--no-fund'], { cwd: ROOT });
    const [{ filename, files }] = JSON.parse(npm('pack', '--json', '--pack-destination', tmp));
    const packed = files.map((f) => f.path);
    for (const needed of ['LICENSE', 'bin/difficode.mjs', 'src/cli.mjs', 'ui/index.html', 'ui/app.js']) assert.ok(packed.includes(needed), needed);
    assert.ok(!packed.some((p) => /^(test|e2e|site|scripts|docs)\//.test(p)), 'only what runs is shipped');

    const prefix = path.join(tmp, 'prefix');
    await mkdir(prefix);
    npm('install', '-g', '--prefix', prefix, path.join(tmp, filename));
    const binDir = WINDOWS ? prefix : path.join(prefix, 'bin');
    const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH');
    const env = { ...process.env, [pathKey]: `${binDir}${path.delimiter}${process.env[pathKey]}` };

    const repo = path.join(tmp, 'repo with space');
    await mkdir(repo);
    run(['git', 'init', '-q', '-b', 'main'], { cwd: repo });
    await writeFile(path.join(repo, 'new.txt'), 'hello\n');
    const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));

    for (const shell of SHELLS) {
      await t.test(shell[0], async () => {
        const sh = (script) => run([...shell, script], { cwd: repo, env, timeout: 30_000 }).trim();
        assert.equal(sh('difficode --version'), version);
        try {
          // Returning at all matters here: the caller reads this pipe until every process closes it.
          const link = new URL(sh('difficode --detach --port 0'));
          const page = await fetch(link.origin);
          assert.equal(page.status, 200);
          assert.match(await page.text(), /<title>difficode<\/title>/);
        } finally {
          sh('difficode stop');
        }
      });
    }

    await t.test('npx, which leaves nothing on PATH, so every hint says npx', () => {
      const npx = (...args) => {
        const command = [...npmCommand(), 'exec', '--yes', '--offline', '--cache', path.join(tmp, 'cache'), '--package', path.join(tmp, filename), '--', 'difficode', ...args];
        const { status, stdout, stderr } = spawnSync(command[0], command.slice(1), { cwd: repo, encoding: 'utf8', timeout: 60_000 });
        return { status, stdout, stderr };
      };
      try {
        const opened = npx('--detach', '--port', '0');
        assert.equal(opened.status, 0, opened.stderr);
        assert.match(opened.stderr, /then run `npx difficode wait`/);
        const waited = npx('wait', '--timeout', '0');
        assert.equal(waited.status, 3, waited.stderr);
        assert.match(waited.stderr, /run `npx difficode wait` again/);
      } finally {
        assert.equal(npx('stop').status, 0);
      }
    });
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 10 });
  }
});
