import { selection } from './catalog.mjs';

export function responsesInput(messages) {
  return messages.flatMap(m => {
    if (m.role === 'tool') return [{ type: 'function_call_output', call_id: m.tool_call_id, output: m.content }];
    if (m.rawOutput) return m.rawOutput;
    return [{ role: m.role, content: m.content || '' }];
  });
}

export function anthropicMessages(messages) {
  const out = [];
  for (const m of messages) {
    const role = m.role === 'tool' ? 'user' : m.role;
    const content = m.role === 'tool'
      ? [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }]
      : m.anthropicContent || [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...(m.tool_calls || []).map(t => ({ type: 'tool_use', id: t.id, name: t.function.name, input: JSON.parse(t.function.arguments) })),
        ];
    if (out.at(-1)?.role === role) out.at(-1).content.push(...content);
    else out.push({ role, content });
  }
  return out;
}

export function requestBody(p, system, messages, tools) {
  if (p.protocol === 'responses') return {
    model: p.model, instructions: system, input: responsesInput(messages), store: false,
    include: ['reasoning.encrypted_content'], max_output_tokens: 8192,
    ...(tools.length ? { tools: tools.map(t => ({ type: 'function', ...t.function, strict: false })) } : {}),
  };
  if (p.protocol === 'anthropic') return {
    model: p.model, max_tokens: 8192, system, messages: anthropicMessages(messages),
    ...(tools.length ? { tools: tools.map(t => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })) } : {}),
  };
  return {
    model: p.model, messages: [{ role: 'system', content: system }, ...messages.map(({ rawOutput, anthropicContent, ...m }) => m)],
    ...(tools.length ? { tools } : {}),
  };
}

export function normalize(p, data) {
  if (p.protocol === 'responses') {
    if (!Array.isArray(data.output) || (data.status && data.status !== 'completed')) throw new Error(`モデルの応答が完了しませんでした (${data.status || 'invalid'})。/clearして再試行してください。`);
    return {
      role: 'assistant', rawOutput: data.output,
      content: data.output.filter(x => x.type === 'message').flatMap(x => x.content || []).map(x => x.text || x.refusal || '').join('\n'),
      tool_calls: data.output.filter(x => x.type === 'function_call').map(x => ({ id: x.call_id, type: 'function', function: { name: x.name, arguments: x.arguments } })),
    };
  }
  if (p.protocol === 'anthropic') {
    if (!Array.isArray(data.content) || !['end_turn', 'tool_use', 'stop_sequence'].includes(data.stop_reason)) throw new Error('Claudeの応答が完了しませんでした。/clearして再試行してください。');
    return { role: 'assistant', anthropicContent: data.content,
      content: data.content.filter(x => x.type === 'text').map(x => x.text).join('\n'),
      tool_calls: data.content.filter(x => x.type === 'tool_use').map(x => ({ id: x.id, type: 'function', function: { name: x.name, arguments: JSON.stringify(x.input) } })),
    };
  }
  const choice = data.choices?.[0];
  if (!choice?.message || !['stop', 'tool_calls'].includes(choice.finish_reason)) throw new Error('応答が空、または途中で終了しました。/clearして再試行してください。');
  return { ...choice.message, role: 'assistant', content: choice.message.content || '' };
}

export function createClient(id, model, { env = process.env, fetchImpl = fetch } = {}) {
  const p = selection(id, model, env);
  return { provider: p, async complete(system, messages, tools) {
    const key = p.env ? env[p.env] : null;
    if (p.env && !key?.trim()) throw new Error(`${p.env} が未設定です。/help または README の設定手順を確認してください。`);
    const path = p.protocol === 'responses' ? '/responses' : p.protocol === 'anthropic' ? '/messages' : '/chat/completions';
    const headers = { 'content-type': 'application/json' };
    if (key) {
      if (p.protocol === 'anthropic') { headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01'; }
      else headers.authorization = `Bearer ${key}`;
    }
    const response = await fetchImpl(p.base + path, {
      method: 'POST', headers, body: JSON.stringify(requestBody(p, system, messages, tools)),
      signal: AbortSignal.timeout(120_000), redirect: 'error',
    });
    if (!response.ok) {
      // Never echo provider bodies: they can contain credentials or user input.
      throw new Error(`APIエラー HTTP ${response.status} (${p.label})。認証・モデルの利用権限・残高・利用制限を確認してください。自動再試行や他社への転送は行いません。`);
    }
    let data;
    try { data = await response.json(); } catch { throw new Error('APIからJSON形式の応答が返りませんでした。'); }
    return normalize(p, data);
  } };
}
