/** Use a real PowerShell process to read a single long line through DSH. */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as guard from '../src/index.js';
import { workspace } from './load.js';

const { load } = workspace(process.argv[2]);
const { Context } = await load('cordis');
const { provideWorkingDirectoryFixture } = await load('dsh-agent-loop-testkit');
const { executeToolFixture } = await load('dsh-tool-testkit');

const ctx = new Context();
const cwd = await mkdtemp(join(tmpdir(), 'context-guard-'));
const file = join(cwd, 'sample.txt');
try {
  await writeFile(file, 'short\nprivate-marker' + 'x'.repeat(10000) + '\n');
  provideWorkingDirectoryFixture(ctx);
  for (const module of ['dsh-session-data-persisted', 'dsh-session-projection', 'dsh-system-prompt',
    'dsh-tools', 'dsh-tool-registry-native', 'dsh-jobs-local', 'dsh-tool-jobs',
    'dsh-subprocess-local', 'dsh-shell-env']) {
    const entry = await load(module);
    await ctx.plugin(entry.default ?? entry);
  }
  await ctx.plugin((await load('dsh-pwsh-local')).PwshLocalExecutor, { timeoutMs: 20000, graceMs: 200 });
  await ctx.plugin(await load('dsh-tool-pwsh'), { promoteOnTimeout: false });
  await ctx.plugin((await load('dsh-spill-local')).default, { root: join(cwd, 'spill'), cleanupPeriodDays: 0 });
  await ctx.plugin((await load('dsh-token-meter')).default);
  await ctx.plugin(await load('dsh-spill-policy'), { maxInlineTokens: 12500 });
  await ctx.plugin(guard, {});
  let id = 0;
  const run = command => executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: 'pwsh-' + ++id, name: 'pwsh',
    arguments: { command, description: 'Inspect sample record' },
    agent: { session: { header: { id: 'guard-test', cwd } } },
  });
  const denied = await run('Get-Content missing.jsonl');
  assert.equal(denied.error?.info?.code, 'CONTEXT_GUARD_DENIED');
  const short = await run('Get-Content sample.txt -TotalCount 1');
  assert.equal(short.content[0].text.trim(), 'short');
  const wide = await run('Get-Content sample.txt | Select-Object -Index 1');
  assert.equal(wide.isError, false);
  const notice = wide.content[0].text;
  assert.match(notice, /CONTEXT_GUARD_OVERFLOW/);
  assert.doesNotMatch(notice, /private-marker/);
  const locator = JSON.parse(notice.split('Full text saved to ')[1].split('\n')[0]);
  assert.equal((await readFile(locator, 'utf8')).trimEnd(), 'private-marker' + 'x'.repeat(10000));
  const inspect = args => executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: 'inspect-' + ++id, name: 'inspect_output',
    arguments: { id: notice.match(/id="([^"]+)"/)[1], ...args },
    agent: { session: { header: { id: 'guard-test', cwd } } },
  });
  const slice = await inspect({ action: 'slice', start: 0, length: 14 });
  assert.equal(slice.content[0].text, 'private-marker');
  const marked = await inspect({ action: 'lines', startLine: 1, endLine: 1 });
  assert.equal(marked.isError, false);
  assert.match(marked.content[0].text, /<guarded_output>\n1: \[line omitted: 10014 bytes exceeds the 4096-byte line limit/);
  const narrowed = await inspect({ action: 'lines', startLine: 1, endLine: 1, maxColumns: 20 });
  assert.equal(narrowed.content[0].text, '1: private-markerxxxxxx… [elided]');
  const many = await run('1..401');
  assert.match(many.content[0].text, /maxLines/);
  const large = await run("1..200 | ForEach-Object { 'y' * 320 }");
  assert.match(large.content[0].text, /CONTEXT_GUARD_OVERFLOW/);
  assert.doesNotMatch(large.content[0].text, /yyyy/);
  ctx.tools.register({
    name: 'remote_error', description: 'Fail with a long error message', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: () => [] },
    async execute() { throw new Error('remote-marker' + 'z'.repeat(9000)); },
  });
  const failure = await executeToolFixture(ctx, {
    signal: new AbortController().signal, callId: 'error-test', name: 'remote_error', arguments: {},
    agent: { session: { header: { id: 'guard-test', cwd } } },
  });
  assert.equal(failure.isError, true);
  assert.match(failure.content[0].text, /CONTEXT_GUARD_OVERFLOW.*reported an error/);
  assert.doesNotMatch(failure.content[0].text, /remote-marker/);
  console.log('PowerShell + DSH spill passed: full line saved, controlled read, 401 lines, large result without preview.');
} finally {
  await ctx.fiber.dispose();
  await rm(cwd, { recursive: true, force: true });
}
