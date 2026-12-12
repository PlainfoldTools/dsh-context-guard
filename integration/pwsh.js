/** Use a real PowerShell process to read a single long line through DSH. */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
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
  assert.equal(wide.error?.info?.code, 'CONTEXT_GUARD_BLOCKED');
  assert.doesNotMatch(JSON.stringify(wide), /private-marker/);
  console.log(wide.content[0].text);
} finally {
  await ctx.fiber.dispose();
  await unlink(file);
  await rmdir(cwd);
}
