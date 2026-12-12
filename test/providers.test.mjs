import test from 'node:test';
import assert from 'node:assert/strict';
import { selection, PROVIDERS } from '../src/catalog.mjs';
import { createClient, requestBody, normalize, anthropicMessages, responsesInput } from '../src/providers.mjs';

const tool = { type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } };
const messages = [{ role: 'user', content: '日本語の質問' }];
test('curated providers, mismatched models and external local endpoints rejected', () => {
  assert.deepEqual(Object.keys(PROVIDERS), ['openai', 'claude', 'google', 'grok', 'plamo', 'llm-jp']);
  assert.throws(() => selection('qwen'));
  assert.throws(() => selection('openai', 'qwen3'));
  assert.throws(() => selection('llm-jp', null, { LLM_JP_BASE_URL: 'https://example.org/v1' }));
  assert.throws(() => selection('llm-jp', null, { LLM_JP_BASE_URL: 'http://key@localhost:8080/v1' }));
  assert.equal(selection('llm-jp', null, { LLM_JP_BASE_URL: 'http://localhost:1234/v1' }).base, 'http://localhost:1234/v1');
  assert.equal(selection('plamo').country, '日本');
});
test('OpenAI and Grok preserve reasoning + function call IDs with stateless requests', () => {
  for (const id of ['openai', 'grok']) {
    const p = selection(id);
    const body = requestBody(p, 'system', messages, [tool]);
    assert.equal(body.store, false); assert.equal(body.tools[0].name, 'read_file');
    assert.ok(body.include.includes('reasoning.encrypted_content'));
    const raw = [{ type: 'reasoning', encrypted_content: 'test-ciphertext' }, { type: 'function_call', call_id: 'c1', name: 'read_file', arguments: '{"path":"a"}' }];
    const reply = normalize(p, { status: 'completed', output: raw });
    assert.equal(reply.tool_calls[0].id, 'c1');
    const input = responsesInput([...messages, reply, { role: 'tool', tool_call_id: 'c1', content: 'file' }]);
    assert.deepEqual(input[1], raw[0]);
    assert.deepEqual(input.at(-1), { type: 'function_call_output', call_id: 'c1', output: 'file' });
  }
});
test('Claude groups tool results, keeps full native content and parses text', () => {
  const p = selection('claude');
  const native = [{ type: 'text', text: '考えます' }, { type: 'tool_use', id: 'c1', name: 'read_file', input: { path: 'a' } }, { type: 'tool_use', id: 'c2', name: 'read_file', input: { path: 'b' } }];
  const reply = normalize(p, { stop_reason: 'tool_use', content: native });
  const wire = anthropicMessages([...messages, reply, { role: 'tool', tool_call_id: 'c1', content: 'a' }, { role: 'tool', tool_call_id: 'c2', content: 'b' }]);
  assert.equal(wire.length, 3); assert.equal(wire[2].content.length, 2);
  assert.deepEqual(wire[1].content, native);
  const body = requestBody(p, 'system', messages, [tool]);
  assert.equal(body.tools[0].input_schema.type, 'object');
});
test('Google, PLaMo and local LLM-jp use chat completions', () => {
  for (const id of ['google', 'plamo', 'llm-jp']) {
    const p = selection(id); const body = requestBody(p, 'system', messages, []);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(normalize(p, { choices: [{ finish_reason: 'stop', message: { content: '回答' } }] }).content, '回答');
  }
});
test('all six adapters send correct URL, authentication, body and reject redirects', async () => {
  for (const id of Object.keys(PROVIDERS)) {
    const p = selection(id); let calls = 0;
    const client = createClient(id, null, { env: p.env ? { [p.env]: 'test-only-not-a-real-key' } : {}, fetchImpl: async (url, init) => {
      calls++;
      assert.equal(init.redirect, 'error');
      assert.equal(url, p.base + (p.protocol === 'anthropic' ? '/messages' : p.protocol === 'responses' ? '/responses' : '/chat/completions'));
      if (p.protocol === 'anthropic') assert.equal(init.headers['x-api-key'], 'test-only-not-a-real-key');
      else if (p.env) assert.equal(init.headers.authorization, 'Bearer test-only-not-a-real-key');
      else assert.equal(init.headers.authorization, undefined);
      assert.equal(JSON.parse(init.body).model, p.model);
      return { ok: true, json: async () => p.protocol === 'responses' ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '回答' }] }] } : p.protocol === 'anthropic' ? { stop_reason: 'end_turn', content: [{ type: 'text', text: '回答' }] } : { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '回答' } }] } };
    } });
    assert.equal((await client.complete('system', messages, [])).content, '回答');
    assert.equal(calls, 1);
  }
});
test('missing key fails before network; API errors do not leak response body or retry', async () => {
  const missing = createClient('openai', null, { env: {}, fetchImpl: () => { throw new Error('must not call'); } });
  await assert.rejects(() => missing.complete('s', messages, []), /未設定/);
  let count = 0;
  const client = createClient('openai', null, { env: { OPENAI_API_KEY: 'fake' }, fetchImpl: async () => { count++; return { ok: false, status: 401, text: async () => 'sensitive-key' }; } });
  await assert.rejects(() => client.complete('s', messages, []), e => e.message.includes('401') && !e.message.includes('sensitive-key'));
  assert.equal(count, 1);
});
test('incomplete or malformed model responses are rejected', () => {
  assert.throws(() => normalize(selection('openai'), { status: 'incomplete', output: [] }));
  assert.throws(() => normalize(selection('claude'), { stop_reason: 'max_tokens', content: [] }));
  assert.throws(() => normalize(selection('google'), { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] }));
});
