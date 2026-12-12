export const PROVIDERS = Object.freeze({
  openai: { label: 'OpenAI', country: '米国', env: 'OPENAI_API_KEY', modelEnv: 'OPENAI_MODEL', model: 'gpt-6-luna-fast', protocol: 'responses', base: 'https://api.openai.com/v1', prefix: /^gpt-/ },
  claude: { label: 'Claude / Anthropic', country: '米国', env: 'ANTHROPIC_API_KEY', modelEnv: 'ANTHROPIC_MODEL', model: 'claude-sonnet-5-5', protocol: 'anthropic', base: 'https://api.anthropic.com/v1', prefix: /^claude-/ },
  google: { label: 'Gemini / Google', country: '米国', env: 'GEMINI_API_KEY', modelEnv: 'GEMINI_MODEL', model: 'gemini-4-hydrogen', protocol: 'chat', base: 'https://generativelanguage.googleapis.com/v1beta/openai', prefix: /^gemini-/ },
  grok: { label: 'Grok / xAI', country: '米国', env: 'XAI_API_KEY', modelEnv: 'XAI_MODEL', model: 'grok-4.7', protocol: 'responses', base: 'https://api.x.ai/v1', prefix: /^grok-/ },
  plamo: { label: 'PLaMo / Preferred Networks', country: '日本', env: 'PLAMO_API_KEY', modelEnv: 'PLAMO_MODEL', model: 'plamo-3.1-prime', protocol: 'chat', base: 'https://api.platform.preferredai.jp/v1', prefix: /^plamo-/, chatOnly: true },
  'llm-jp': { label: 'LLM-jp / 国立情報学研究所', country: '日本', modelEnv: 'LLM_JP_MODEL', model: 'llm-jp/llm-jp-4-8b-thinking', protocol: 'chat', base: 'http://127.0.0.1:8080/v1', prefix: /^llm-jp\/llm-jp-/, chatOnly: true },
});

export function selection(id = 'openai', model, env = process.env) {
  const p = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null;
  if (!p) throw new Error(`提供元が不明です: ${id}`);
  const chosen = model || env[p.modelEnv] || p.model;
  if (typeof chosen !== 'string' || !p.prefix.test(chosen) || !/^[\w./-]+$/.test(chosen)) throw new Error('この提供元のモデルIDを指定してください。');
  let base = p.base;
  if (id === 'llm-jp') {
    base = env.LLM_JP_BASE_URL || base;
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error('LLM-jpの接続先は認証情報を含まないlocalhost URLに限定しています。');
  }
  return { ...p, id, model: chosen, base: base.replace(/\/$/, '') };
}
