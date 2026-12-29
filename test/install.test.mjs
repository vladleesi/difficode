// Installs the packed package the way a user does and runs it by name from another directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('a global install puts a working difficode on PATH', { skip: process.platform === 'win32' && 'POSIX shells only' }, async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'difficode-install-'));
  try {
    const run = (cmd, args, options) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
    const npm = (...args) =>
      run('npm', [...args, '--cache', path.join(tmp, 'cache'), '--offline', '--no-audit', '--no-fund'], { cwd: ROOT });
    const [{ filename, files }] = JSON.parse(npm('pack', '--json', '--pack-destination', tmp));
    const packed = files.map((f) => f.path);
    for (const needed of ['bin/difficode.mjs', 'src/cli.mjs', 'ui/index.html', 'ui/app.js']) assert.ok(packed.includes(needed), needed);
    assert.ok(!packed.some((p) => /^(test|site|scripts)\//.test(p)), 'only what runs is shipped');

    const prefix = path.join(tmp, 'prefix');
    npm('install', '-g', '--prefix', prefix, path.join(tmp, filename));

    const repo = path.join(tmp, 'repo with space');
    await mkdir(repo);
    const env = { ...process.env, PATH: `${path.join(prefix, 'bin')}${path.delimiter}${process.env.PATH}` };
    const sh = (script) => run('/bin/sh', ['-c', script], { cwd: repo, env }).trim();
    const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(sh('difficode --version'), version);

    sh('git init -q -b main');
    await writeFile(path.join(repo, 'new.txt'), 'hello\n');
    try {
      const link = new URL(sh('difficode --detach --port 0'));
      const page = await fetch(link.origin);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /<title>difficode<\/title>/);
    } finally {
      sh('difficode stop || true');
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
