/** Use a real PowerShell process to read a single long line through DSH. */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as guard from '../src/index.js';

const root = resolve(process.argv[2] ?? '../dsh', 'packages/shell/tool-pwsh/package.json');
const require = createRequire(root);
const load = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)));
const { Context } = await load('cordis');
const { executeToolFixture } = await load('dsh-tool-testkit');
const ctx = new Context();
const cwd = await mkdtemp(join(tmpdir(), 'context-guard-'));
const file = join(cwd, 'sample.txt');
try {
  await writeFile(file, 'short\nprivate-marker' + 'x'.repeat(10000) + '\n');
  (await load('dsh-agent-loop-testkit')).provideWorkingDirectoryFixture(ctx);
  for (const module of ['dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native',
    'dsh-jobs-local', 'dsh-tool-jobs', 'dsh-subprocess-local', 'dsh-shell-env']) {
    const entry = await load(module);
    await ctx.plugin(entry.default ?? entry);
  }
  await ctx.plugin((await load('dsh-pwsh-local')).PwshLocalExecutor, { timeoutMs: 20000, graceMs: 200 });
  await ctx.plugin(await load('dsh-tool-pwsh'), { promoteOnTimeout: false });
  const spill = resolve(process.argv[2] ?? '../dsh', 'packages/spill');
  const local = await import(pathToFileURL(join(spill, 'spill-local/lib/index.js')));
  const policy = await import(pathToFileURL(join(spill, 'spill-policy/lib/index.js')));
  await ctx.plugin(local.default, { root: join(cwd, 'spill'), cleanupPeriodDays: 0 });
  await ctx.plugin((await load('dsh-session-projection')).default);
  const meter = await import(pathToFileURL(resolve(spill, '../llm/token-meter/lib/index.js')));
  await ctx.plugin(meter.default);
  await ctx.plugin(policy, { maxInlineTokens: 12500 });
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
  const refused = await inspect({ action: 'lines', startLine: 1, endLine: 1 });
  assert.equal(refused.error?.info?.code, 'CONTEXT_GUARD_BLOCKED');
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
