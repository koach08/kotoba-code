import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

test('CLI talks to a local OpenAI-compatible server over real HTTP', async t => {
  let received;
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    received = { url: req.url, body: JSON.parse(body), auth: req.headers.authorization };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '日本語のHTTPテスト応答です。' } }] }));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const child = spawn(process.execPath, ['src/cli.mjs', '--provider', 'llm-jp', '--prompt', 'こんにちは'], {
    env: { PATH: process.env.PATH, LLM_JP_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', error = '';
  child.stdout.on('data', chunk => output += chunk); child.stderr.on('data', chunk => error += chunk);
  const timer = setTimeout(() => child.kill(), 10000); t.after(() => clearTimeout(timer));
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  assert.equal(code, 0, error); assert.match(output, /日本語のHTTPテスト応答/);
  assert.equal(received.url, '/v1/chat/completions');
  assert.equal(received.body.model, 'llm-jp/llm-jp-4-8b-thinking');
  assert.equal(received.body.messages.at(-1).content, 'こんにちは');
  assert.equal(received.body.tools, undefined); assert.equal(received.auth, undefined);
});
