import test from 'node:test';
import assert from 'node:assert/strict';
import { preflight } from '../src/preflight.js';

test('flags direct full reads of conspicuously large artifacts', () => {
  for (const command of [
    'cat app.min.js',
    'Get-Content "dist/app.js.map"',
    'type events.jsonl',
    'gc --raw data.jsonl',
  ]) {
    assert.match(preflight(command), /excessive output/i);
  }
});

test('flags unbounded git history, including all-ref history', () => {
  assert.match(preflight('git log'), /add a commit limit/i);
  assert.match(preflight('git log --all --oneline'), /all refs/i);
});

test('flags recursive file dumps', () => {
  assert.match(preflight('Get-ChildItem -Recurse | Get-Content'), /Recursive file dump/i);
  assert.match(preflight('find . -type f -exec cat {} \\;'), /Recursive file dump/i);
  assert.match(preflight('rg --files | xargs cat'), /Recursive file dump/i);
});

test('allows bounded reads and limited history', () => {
  for (const command of [
    'cat app.min.js | head -n 20',
    'Get-ChildItem -Recurse | Get-Content | Select-Object -First 10',
    'git log -1',
    'git log --all -n 20 --oneline',
  ]) {
    assert.equal(preflight(command), undefined, command);
  }
});

test('ignores quoted examples, harmless output commands, and ordinary files', () => {
  for (const command of [
    'echo "cat app.min.js"',
    'printf "git log --all"',
    'cat README.md',
    'git log -S "cat app.min.js" -n 3',
    '',
  ]) {
    assert.equal(preflight(command), undefined, command);
  }
});

test('a row limit on an artifact does not bound its width', () => {
  for (const cmd of ["sed -n '42p' events.jsonl", 'head -n 1 bundle.min.js', 'Get-Content -Tail 1 events.ndjson']) {
    assert.match(preflight(cmd), /byte range/);
  }
});

test('leaves redirects, compound commands and bounded pipelines alone', () => {
  for (const cmd of ['git log > history.txt', 'git log --output=history.txt', 'git log | head',
    'git log | wc -l', 'git log && echo done', "sed -n '42p' events.jsonl | cut -b 1-240",
    'Get-ChildItem -Recurse | Get-Content | Measure-Object', 'git log --max-count=3']) {
    assert.equal(preflight(cmd), undefined, cmd);
  }
});
