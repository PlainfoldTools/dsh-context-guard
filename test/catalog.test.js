import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalog } from '../src/catalog.js';

async function fixture(limits = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-catalog-'));
  let index = 0;
  const catalog = createCatalog({ maxSessionBytes: 100, maxGlobalBytes: 200, ttlHours: 1, ...limits });
  async function save(sessionId, text, pause) {
    return catalog.save(sessionId, text, async () => {
      if (pause) await pause;
      const locator = join(root, `${index++}.txt`);
      await writeFile(locator, text);
      return { locator, bytes: Buffer.byteLength(text), retrievalHint: 'read it' };
    });
  }
  return { root, catalog, save, close: () => rm(root, { recursive: true, force: true }) };
}

test('saves, reads only for the owning session, recognizes its path, and finds duplicates', async () => {
  const f = await fixture();
  try {
    const saved = await f.save('s1', 'héllo');
    assert.deepEqual(await f.catalog.read('s1', saved.id), 'héllo');
    assert.equal(await f.catalog.read('s2', saved.id), undefined);
    assert.equal(f.catalog.hasPath('s1', saved.ref.locator), true);
    assert.equal(f.catalog.hasPath('s2', saved.ref.locator), false);
    assert.deepEqual(await f.catalog.find('s1', 'héllo'), saved);
    assert.equal(await f.catalog.find('s2', 'héllo'), undefined);
  } finally { await f.close(); }
});

test('reserves quotas before concurrent writes and releases reservation on failure', async () => {
  const f = await fixture({ maxSessionBytes: 5, maxGlobalBytes: 5 });
  try {
    let release;
    const pause = new Promise(resolve => { release = resolve; });
    const first = f.save('s1', '12345', pause);
    await assert.rejects(f.save('s1', 'x'), /quota exceeded/);
    release();
    await first;
    await assert.rejects(f.save('s2', 'x'), /quota exceeded/);
  } finally { await f.close(); }
  const g = await fixture({ maxSessionBytes: 5, maxGlobalBytes: 5 });
  try {
    await assert.rejects(g.catalog.save('s1', '12345', async () => { throw new Error('disk full'); }), /disk full/);
    await g.save('s1', '12345');
  } finally { await g.close(); }
});

test('rejects changed file content and inconsistent spill metadata', async () => {
  const f = await fixture();
  try {
    const saved = await f.save('s1', 'original');
    await writeFile(saved.ref.locator, 'modified');
    assert.equal(await f.catalog.read('s1', saved.id), undefined);
    await assert.rejects(f.catalog.save('s1', 'text', async () => ({ locator: join(f.root, 'bad'), bytes: 9 })), /inconsistent metadata/);
  } finally { await f.close(); }
});
test('expires owned files and releases quota without removing modified files', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  const f = await fixture({ maxSessionBytes: 8 });
  try {
    const first = await f.save('s', '1234');
    const second = await f.save('s', 'abcd');
    await writeFile(second.ref.locator, 'edit');
    t.mock.timers.tick(3_600_001);
    await f.save('s', '12345678');
    assert.equal(await f.catalog.read('s', first.id), undefined);
    const { readFile } = await import('node:fs/promises');
    await assert.rejects(readFile(first.ref.locator), { code: 'ENOENT' });
    assert.equal(await readFile(second.ref.locator, 'utf8'), 'edit');
  } finally { await f.close(); }
});
