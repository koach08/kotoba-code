# 実験用eveランタイム

通常のCLIは`src/cli.mjs`です。`agent/`は将来の拡張検討用に残した別ランタイムで、初版の製品機能には含めません。
通常利用にeveやVercelのアカウントは必要ありません。

開発者がこの実験を扱う場合はNode.js 26で開発依存をインストールします。

```sh
npm ci
npm run typecheck
```

`npm run eve:dev`はeve独自の端末UI・認証・ツール・保存機構を使います。
設定は直接OpenAI接続です。Kotoba Code CLIのパス制限・承認・会話破棄の仕様とは別です。
公開されたサーバーとして運用しないでください。この経路の実モデル接続は検証していません。
eveの利用方法はインストールした`node_modules/eve/docs/README.md`から確認してください。
