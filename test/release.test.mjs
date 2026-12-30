import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isNew, notesFor, parseVersion } from '../scripts/release.mjs';

test('only plain semantic versions are accepted', () => {
  assert.deepEqual(parseVersion('1.20.3'), [1, 20, 3]);
  for (const bad of ['1.2', 'v1.2.3', '01.2.3', '1.2.3-beta', '']) assert.throws(() => parseVersion(bad), /MAJOR\.MINOR\.PATCH/, bad);
});

test('a version is released once and never goes backwards', () => {
  const tags = ['v0.1.0', 'v0.9.0', 'v0.10.0', 'nightly'];
  assert.equal(isNew('0.10.0', tags), false);
  assert.equal(isNew('0.1.0', tags), false, 'an old tag stays as it is');
  assert.equal(isNew('0.10.1', tags), true);
  assert.equal(isNew('0.1.0', []), true);
  assert.throws(() => isNew('0.9.5', tags), /lower than the released 0\.10\.0/);
});

test('release notes come from the matching changelog section', async () => {
  const log = '# Changelog\n\n## 0.10.0\n\n- ten\n\n### Fixes\n\n- more\n\n## 0.1.0\n\n- one\n';
  assert.equal(notesFor(log, '0.10.0'), '- ten\n\n### Fixes\n\n- more');
  assert.equal(notesFor(log, '0.1.0'), '- one');
  assert.throws(() => notesFor(log, '0.2.0'), /no notes/);

  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(notesFor(await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8'), version));
});

// CI runs the script on Linux. Stand-ins for git, npm and gh show what it would do, without doing it.
test('the script publishes a new version once, with its package and notes', { skip: process.platform === 'win32' }, async () => {
  const bin = await mkdtemp(path.join(os.tmpdir(), 'difficode-release-'));
  try {
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const calls = path.join(bin, 'gh.txt');
    const script = async (name, body) => {
      await writeFile(path.join(bin, name), `#!/bin/sh\n${body}\n`);
      await chmod(path.join(bin, name), 0o755);
    };
    const published = path.join(bin, 'npm.txt');
    const npmHas = (versions) => script('npm', `case "$1" in
      pack) echo '[{"filename":"difficode.tgz"}]';;
      view) echo '${JSON.stringify(versions)}';;
      publish) printf '%s ' "$@" > "${published}"; echo published;;
    esac`);
    await npmHas(['0.0.1']);
    await script('gh', `printf '%s\\n' "$@" > "${calls}"; echo https://example.com/release`);
    const release = async (tag, ...args) => {
      await script('git', `case "$1" in ls-remote) printf 'abc\\trefs/tags/${tag}\\n';; *) echo c0ffee;; esac`);
      return new Promise((resolve) => {
        const file = fileURLToPath(new URL('../scripts/release.mjs', import.meta.url));
        execFile(process.execPath, [file, ...args], { env: { ...process.env, PATH: bin } }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
      });
    };

    assert.deepEqual(await release(`v${version}`), { code: 0, stdout: `v${version} is already released.\n`, stderr: '' });
    assert.equal((await release('v0.0.1', '--check')).stdout, `v${version} will be released.\n`);
    const typo = await release('v0.0.1', '--help');
    assert.deepEqual([typo.code, typo.stderr], [1, 'release: unknown option: --help. Only --check exists.\n']);
    const older = await release('v999.0.0');
    assert.equal(older.code, 1);
    assert.match(older.stderr, /^release: .* is lower than the released 999\.0\.0/);
    await assert.rejects(readFile(calls), 'nothing was released so far');
    await assert.rejects(readFile(published), 'nothing was published so far');

    assert.equal((await release('v0.0.1')).stdout, 'published\nhttps://example.com/release\n');
    assert.equal(await readFile(published, 'utf8'), 'publish ./difficode.tgz --access public ');
    const args = (await readFile(calls, 'utf8')).split('\n');
    assert.deepEqual(args.slice(0, 9), ['release', 'create', `v${version}`, 'difficode.tgz', '--target', 'c0ffee', '--title', version, '--notes']);

    await rm(published);
    for (const versions of [version, ['0.0.1', version]]) {
      await npmHas(versions);
      assert.equal((await release('v0.0.1')).stdout, 'https://example.com/release\n');
      await assert.rejects(readFile(published), 'a version npm already has is not published again');
    }
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});
