import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../src/index.js';

async function fixture(t, config = {}) {
  const root = await mkdtemp(join(tmpdir(), 'guard-results-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hooks = {};
  const writes = [];
  const store = {
    async saveText(input) {
      const locator = join(root, writes.length + '.txt');
      writes.push({ ...input, locator });
      await writeFile(locator, input.content);
      return { locator, bytes: Buffer.byteLength(input.content) };
    },
  };
  const meter = { estimateMessage: msg => msg.content.reduce((sum, b) => sum + b.text.length, 0) };
  apply({
    get: name => ({ tokenMeter: meter, spillStore: store })[name],
    tools: { guard() {}, register(tool) { hooks.tool = tool; } },
    on(name, fn) { hooks[name] = fn; },
  }, config);
  const agent = { session: { header: { id: 'one' } } };
  const step = turn => hooks['agent/pre-step']({ agent, turn }, async () => {});
  const call = (text, extra = {}, decision = { kind: 'accept' }, isError = false) =>
    hooks['tools/post-execute']({ agent, name: 'mcp_sample', callId: 'a', ...extra },
      { content: [{ type: 'text', text }], isError }, async () => decision);
  return { call, writes, step, store, agent, tool: hooks.tool };
}

test('preserves remote failure status and writes all text blocks without returning a preview', async t => {
  const { call, writes, tool, agent } = await fixture(t, { maxLines: 2 });
  const image = { type: 'image', attachment: {} };
  const content = [{ type: 'text', text: 'private\r' }, image, { type: 'text', text: '\nb\nc' }];
  const result = await call('raw', {}, { kind: 'accept', content }, true);
  assert.equal(result.kind, 'accept');
  assert.equal(result.content[1], image);
  const notice = result.content[0].text;
  assert.match(notice, /^\[CONTEXT_GUARD_WARNING\]\n/);
  assert.match(notice, /<\/guarded_output>$/);
  assert.match(notice, /reported an error/);
  assert.match(notice, /3 lines/);
  assert.doesNotMatch(notice, /private/);
  assert.equal(await readFile(writes[0].locator, 'utf8'), 'private\r\nb\nc');
  const args = { id: notice.match(/id="([^"]+)"/)[1], action: 'tail', count: 1 };
  const signal = new AbortController().signal;
  assert.equal(await tool.execute(args, { agent, signal }), '3: c');
  await assert.rejects(tool.execute(args, { agent: { session: { header: { id: 'other' } } }, signal }), /unavailable/);
});

test('charges parallel outputs across steps and resets at a new turn', async t => {
  const { step, call, writes } = await fixture(t, { maxTurnTokens: 9 });
  await step(1);
  const results = await Promise.all([call('abcde'), call('fghij')]);
  assert.equal(results.filter(r => !r.content).length, 1);
  assert.equal(writes.length, 1);
  await step(1);
  assert.match((await call('z')).content[0].text, /maxTurnTokens/);
  await step(2);
  assert.equal((await call('abcde')).content, undefined);
});

test('uses the meter and avoids duplicating exact outputs and oversized file reads', async t => {
  const { call, writes } = await fixture(t, { maxTokens: 5 });
  const first = await call('secret');
  assert.match(first.content[0].text, /maxTokens/);
  assert.deepEqual(await call('secret'), first);
  const read = await call('different', { name: 'read', arguments: { file_path: writes[0].locator } });
  assert.equal(read.kind, 'block');
  const shell = await call('different', { name: 'pwsh', arguments: { command: 'Get-Content ' + writes[0].locator } });
  assert.equal(shell.kind, 'block');
  assert.equal(writes.length, 1);
});

test('inspect_output returns a marker for wide lines instead of a block', async t => {
  const { call, tool, agent } = await fixture(t, { maxLineBytes: 200 });
  const blocked = await call('x'.repeat(500));
  const id = blocked.content[0].text.match(/id="([^"]+)"/)[1];
  const signal = new AbortController().signal;
  const marked = await tool.execute({ id, action: 'lines', startLine: 1, endLine: 1 }, { agent, signal });
  assert.match(marked, /^\[CONTEXT_GUARD_WARNING\]\n/);
  assert.match(marked, /<guarded_output>\n1: \[line omitted: 500 bytes exceeds the 200-byte line limit/);
  assert.match(marked, /<\/guarded_output>$/);
  const narrowed = await tool.execute({ id, action: 'lines', startLine: 1, endLine: 1, maxColumns: 20 }, { agent, signal });
  assert.equal(narrowed, `1: ${'x'.repeat(20)}… [elided]`);
});

test('never exposes text or exception messages on storage failure, or undoes other policies', async t => {
  const { call, store, writes } = await fixture(t, { maxBytes: 1 });
  store.saveText = async () => { throw new Error('sensitive details'); };
  const failed = await call('private');
  assert.equal(failed.kind, 'block');
  assert.doesNotMatch(JSON.stringify(failed), /private|sensitive/);
  const denied = { kind: 'block', feedback: [] };
  assert.equal(await call('private', {}, denied), denied);
  assert.equal(writes.length, 0);
});
