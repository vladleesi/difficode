import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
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
