import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/workspace.mjs';
import { runTurn, demoClient } from '../src/agent.mjs';

async function setup(t, approve = async () => false, shell = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'kotoba-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'hello.txt'), 'こんにちは\n');
  return Workspace.open(root, approve, shell);
}
test('blocks traversal, absolute paths, secrets, symlinks and hardlinks', async t => {
  const w = await setup(t);
  await writeFile(path.join(w.root, '.env'), 'fake-test-key');
  let symlinkCreated = false;
  try { await symlink('hello.txt', path.join(w.root, 'alias')); symlinkCreated = true; }
  catch (e) { if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(e.code)) throw e; }
  await link(path.join(w.root, 'hello.txt'), path.join(w.root, 'hardlink'));
  for (const p of ['../outside', '/etc/passwd', '.env', '.env.local', '.git/config', 'secret.pem', 'hardlink', ...(symlinkCreated ? ['alias'] : [])]) await assert.rejects(() => w.text(p), p);
  const files = await w.execute('list_files', { path: '.' });
  assert.ok(!files.includes('.env'));
  assert.ok(!files.includes('alias'));
});
test('reads files, rejects binary/large files and invalid tools/arguments', async t => {
  const w = await setup(t);
  assert.equal(await w.text('hello.txt'), 'こんにちは\n');
  await writeFile(path.join(w.root, 'binary'), Buffer.from([0, 1]));
  await writeFile(path.join(w.root, 'large'), 'x'.repeat(128001));
  await assert.rejects(() => w.text('binary'));
  await assert.rejects(() => w.text('large'));
  await assert.rejects(() => w.execute('unknown', {}));
  await assert.rejects(() => w.execute('constructor', {}));
  await assert.rejects(() => w.execute('read_file', { path: 1 }));
  await assert.rejects(() => w.execute('write_file', { path: 'new.txt' }));
});
test('denied changes do not write; approved changes show exact before/after', async t => {
  const w = await setup(t);
  await w.execute('write_file', { path: 'new.txt', content: 'no' });
  await assert.rejects(() => readFile(path.join(w.root, 'new.txt')));
  let preview;
  w.approve = async text => { preview = text; return true; };
  await w.execute('replace_text', { path: 'hello.txt', old_text: 'こんにちは', new_text: '$& こんばんは' });
  assert.match(preview, /変更前/); assert.match(preview, /変更後/);
  assert.equal(await w.text('hello.txt'), '$& こんばんは\n');
  await assert.rejects(() => w.execute('replace_text', { path: 'hello.txt', old_text: '', new_text: 'x' }));
  await w.execute('write_file', { path: 'new.txt', content: 'new' });
  assert.equal(await w.text('new.txt'), 'new');
});
test('changes during approval are detected', async t => {
  const w = await setup(t);
  w.approve = async () => { await writeFile(path.join(w.root, 'hello.txt'), 'concurrent edit'); return true; };
  await assert.rejects(() => w.execute('write_file', { path: 'hello.txt', content: 'overwrite' }), /確認中/);
  assert.equal(await w.text('hello.txt'), 'concurrent edit');
});
test('shell is disabled by default, denied commands have no effects', async t => {
  const w = await setup(t);
  await assert.rejects(() => w.execute('run_command', { command: 'echo test' }));
  w.allowShell = true;
  assert.match(await w.execute('run_command', { command: 'echo test' }), /拒否/);
});
test('explicitly approved command runs inside selected workspace', async t => {
  const w = await setup(t, async () => true, true);
  const output = await w.execute('run_command', { command: 'node -e "console.log(process.cwd())"' });
  assert.match(output, /exit=0/);
  assert.ok(output.includes(w.root));
});
test('offline demo uses actual file tool, never a network model', async t => {
  const w = await setup(t); const messages = [];
  await runTurn({ client: demoClient(), workspace: w, messages, prompt: 'demo' });
  assert.ok(messages.some(m => m.role === 'tool' && m.content.includes('hello.txt')));
});
test('agent applies approved model tool calls then returns final response', async t => {
  const w = await setup(t, async () => true); let step = 0;
  const client = { async complete(_s, messages) {
    if (step++ === 0) return { role: 'assistant', content: '', tool_calls: [{ id: 'edit-1', function: { name: 'replace_text', arguments: JSON.stringify({ path: 'hello.txt', old_text: 'こんにちは', new_text: 'こんばんは' }) } }] };
    assert.equal(messages.at(-1).role, 'tool');
    return { role: 'assistant', content: '編集しました。' };
  } };
  await runTurn({ client, workspace: w, messages: [], prompt: '挨拶を変えて' });
  assert.equal(await w.text('hello.txt'), 'こんばんは\n');
});
test('tool errors return to model and calls are bounded', async t => {
  const w = await setup(t); const messages = [];
  const client = { async complete() { return { role: 'assistant', tool_calls: [{ id: 'bad', function: { name: 'read_file', arguments: '{bad' } }] }; } };
  await assert.rejects(() => runTurn({ client, workspace: w, messages, prompt: 'test', maxSteps: 2 }), /2回/);
  assert.equal(messages.filter(m => m.role === 'tool').length, 2);
  assert.ok(messages.at(-1).content.startsWith('ツールエラー'));
});
