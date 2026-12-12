#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { PROVIDERS } from './catalog.mjs';
import { createClient } from './providers.mjs';
import { Workspace, clean } from './workspace.mjs';
import { runTurn, demoClient } from './agent.mjs';

const HELP = `Kotoba Code — 日本語のコーディングCLI (v0.1.0 alpha)

使い方:
  kotoba-code --provider openai --cwd ./project
  kotoba-code --provider claude --prompt 'READMEを読んで改善点を教えて'
  kotoba-code --provider google --allow-shell
  kotoba-code --provider llm-jp
  kotoba-code --demo                 # キー不要・AI生成なし
  kotoba-code --models               # 提供元と接続先一覧

オプション:
  --provider <名前>  openai / claude / google / grok / plamo / llm-jp
  --model <ID>       選択した提供元のモデルID（利用権限は各社で確認）
  --cwd <パス>      作業ディレクトリ（既定: 現在のディレクトリ）
  --prompt <依頼>   1回実行して終了。非対話時の編集承認は常に拒否
  --chat            ファイルツールを使わない
  --allow-shell     毎回の確認付きでシェル実行を許可（サンドボックスではありません）

対話コマンド:
  /model <提供元> [モデルID]  切り替え。以前の会話は破棄
  /models  /status  /clear  /help  /quit

APIキーは環境変数で設定。キーを会話に入力しないでください。
クラウド選択時はプロンプトと読んだファイルが選択先に送られます。
PLaMo・LLM-jpは初版ではチャットのみ。外部APIとの実接続は未検証です。`;

async function main() {
  const { values } = parseArgs({ options: {
    provider: { type: 'string', default: 'openai' }, model: { type: 'string' }, cwd: { type: 'string', default: process.cwd() },
    prompt: { type: 'string' }, chat: { type: 'boolean' }, 'allow-shell': { type: 'boolean' }, demo: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, models: { type: 'boolean' }, version: { type: 'boolean' },
  } });
  if (values.help) { console.log(HELP); return; }
  if (values.version) { console.log('0.1.0-alpha.1'); return; }
  const list = () => Object.entries(PROVIDERS).forEach(([id, p]) => console.log(`${id.padEnd(8)} ${p.label} (${p.country})\n         ${p.base}\n         既定モデル: ${p.model} | ${p.chatOnly ? 'チャットのみ' : 'ツール対応アダプター'} | キー: ${p.env || '不要（サーバー別途起動）'}`));
  if (values.models) { list(); return; }
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  if (!interactive && !values.prompt && !values.demo) throw new Error('非対話時は --prompt または --demo を指定してください。');
  let rl;
  const question = async q => {
    if (!rl) rl = createInterface({ input: stdin, output: stdout });
    return rl.question(q);
  };
  const approve = async detail => {
    console.log('\n' + clean(detail));
    if (!interactive) { console.log('非対話モード: 承認できないため拒否しました。'); return false; }
    return (await question('\n実行する場合だけ yes と入力 > ')).trim() === 'yes';
  };
  try {
    const workspace = await Workspace.open(values.cwd, approve, values['allow-shell']);
    let client = values.demo ? demoClient() : createClient(values.provider, values.model);
    let messages = [];
    const status = () => {
      console.log(`\nKotoba Code | ${client.provider?.label || 'オフラインデモ'} | ${client.provider?.model || '決まった応答'}\n作業先: ${clean(workspace.root)}\n送信先: ${client.provider?.base || '外部送信なし'}\nシェル: ${workspace.allowShell ? '確認付きで有効（OS隔離なし）' : '無効'}`);
    };
    const turn = async prompt => {
      try { await runTurn({ client, workspace, messages, prompt,
        chatOnly: !values.demo && (values.chat || client.provider.chatOnly),
        onText: text => console.log('\n' + text), onTool: name => console.log(`  → ${name}`),
      }); } catch (e) { messages = []; throw e; }
    };
    status();
    console.log('外部API実接続は未検証のalpha版です。/helpで操作説明。');
    if (values.demo) { await turn('ファイル一覧を表示して'); return; }
    if (values.prompt) { await turn(values.prompt); return; }
    while (true) {
      let line;
      try { line = (await question('\nことば > ')).trim(); } catch { break; }
      if (!line) continue;
      if (['/quit', '/exit'].includes(line)) break;
      try {
        if (line === '/help') console.log(HELP);
        else if (line === '/models') list();
        else if (line === '/status') status();
        else if (line === '/clear') { messages = []; console.log('会話をリセットしました。'); }
        else if (line.startsWith('/model ')) {
          const [, provider, model, ...extra] = line.split(/\s+/);
          if (extra.length) throw new Error('/model <提供元> [モデルID] の形式です。');
          client = createClient(provider, model); messages = [];
          console.log('提供元を切り替え、以前の会話を破棄しました。'); status();
        } else if (line.startsWith('/')) console.log('不明なコマンドです。/help を確認してください。');
        else await turn(line);
      } catch (error) { console.error(`エラー: ${clean(error.message)}`); }
    }
  } finally { rl?.close(); }
}
main().catch(error => { console.error(`エラー: ${clean(error.message)}`); process.exitCode = 1; });
