import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';

test('a reader sees a whole file while writes overlap, and no temporary file is left', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'difficode-store-'));
  try {
    const store = openStore(dir);
    const body = 'x'.repeat(50_000);
    await store.write('state.json', { n: -1, body });
    let done = false;
    const reader = (async () => {
      while (!done) assert.equal(JSON.parse(await store.readText('state.json')).body, body);
    })();
    await Promise.all(Array.from({ length: 30 }, (_, n) => store.write('state.json', { n, body })));
    done = true;
    await reader;
    assert.deepEqual(await readdir(store.dir), ['state.json']);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});

test('missing or broken state reads as null', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'difficode-store-'));
  try {
    const store = openStore(dir);
    assert.equal(await store.readJson('none.json'), null);
    assert.equal(await store.readText('none.md'), null);
    await store.write('bad.json', '{ half');
    assert.equal(await store.readJson('bad.json'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a write that cannot land fails and leaves no temporary file', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'difficode-store-'));
  try {
    const store = openStore(dir);
    await mkdir(store.path(path.join('taken.json', 'inside')), { recursive: true });
    await assert.rejects(store.write('taken.json', {}));
    assert.deepEqual(await readdir(store.dir), ['taken.json']);
    await store.write('gone.json', {});
    await store.remove('gone.json');
    assert.equal(await store.readText('gone.json'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
