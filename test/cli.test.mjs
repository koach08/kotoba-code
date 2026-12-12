import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const cli = args => spawnSync(process.execPath, ['src/cli.mjs', ...args], { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 10000 });
test('help, provider catalog and demo work with no keys', () => {
  for (const args of [['--help'], ['--models'], ['--version'], ['--demo']]) {
    const result = cli(args); assert.equal(result.status, 0, result.stderr); assert.ok(result.stdout.length > 0);
  }
  assert.match(cli(['--demo']).stdout, /デモ完了/);
});
test('bad provider/options and missing keys exit with useful errors', () => {
  assert.equal(cli(['--provider', 'qwen', '--prompt', 'test']).status, 1);
  assert.equal(cli(['--unknown']).status, 1);
  const missing = cli(['--prompt', 'test']);
  assert.equal(missing.status, 1); assert.match(missing.stderr, /OPENAI_API_KEY が未設定/);
});
