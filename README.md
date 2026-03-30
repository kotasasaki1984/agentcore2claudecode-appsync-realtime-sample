# AgentCore + AppSync Event API Streaming Sample

AgentCore 上の Claude Code の出力を、AppSync Event API でリアルタイムにブラウザへストリーミングするサンプルです。

## アーキテクチャ

```
Browser (React + Cognito 認証)
  │
  │ ① プロンプト送信
  │    POST → Lambda Function URL
  ▼
Trigger Lambda
  │
  │ ② InvokeAgentRuntimeCommand
  ▼
AgentCore Runtime (Docker コンテナ)
  │
  │ ③ claude-agent-sdk → Claude Code CLI
  │    TextBlock を出力するたびに↓
  │
  │ ④ HTTP POST (SigV4 認証)
  ▼
AppSync Event API (/dialog/{jobId})
  │
  │ ⑤ WebSocket で配信
  ▼
Browser (テキストチャンクを受信 → 画面に追記)
```

1. ユーザーがブラウザからプロンプトを送信します
2. Trigger Lambda が AgentCore Runtime を invoke します
3. AgentCore 上の Claude Code がプロンプトを受け取り、処理を開始します
4. Claude Code がテキストを出力するたびに、エージェントが Event API に publish します
5. ブラウザは WebSocket で購読しており、テキストがリアルタイムに画面に表示されます

## 構成

```
├── bin/app.ts                    # CDK エントリポイント
├── lib/streaming-sample-stack.ts # CDK スタック (Cognito + Event API + AgentCore + Lambda)
├── agent/
│   ├── agent.py                  # Python エージェント (Claude Code + Event API publish)
│   ├── Dockerfile                # AgentCore 用コンテナ (Python 3.12 + Node.js 22)
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.tsx               # ターミナル風 UI
│   │   ├── EventApiClient.ts     # Event API WebSocket クライアント
│   │   ├── auth.ts               # Cognito 認証
│   │   └── config.ts             # 環境変数設定
│   └── ...
└── scripts/
    └── deploy-agent.sh           # AgentCore イメージ手動デプロイ
```

## 前提条件

- Node.js 22+
- AWS CLI v2 (認証済みプロファイル)
- Docker 互換ランタイム (Colima 推奨。Docker Desktop は商用利用に有料ライセンスが必要)

```bash
# Colima のインストール (macOS)
brew install colima docker
colima start --arch aarch64 --vm-type vz
```

## セットアップ

### Step 1: CDK デプロイ

```bash
npm install
npx cdk bootstrap --profile <your-profile>  # 初回のみ
npx cdk deploy -c stage=dev --profile <your-profile> --outputs-file cdk-outputs.json
```

デプロイ完了後、`cdk-outputs.json` に以下が出力されます:

- `UserPoolId` / `UserPoolClientId` — Cognito 認証情報
- `EventApiHttpEndpoint` / `EventApiRealtimeEndpoint` — Event API エンドポイント
- `TriggerFunctionUrl` — Lambda Function URL
- `AgentCoreRuntimeId` / `AgentCoreRuntimeArn` — AgentCore Runtime

### Step 2: フロントエンド設定・起動

```bash
cd frontend
npm install
```

`cdk-outputs.json` の値を `frontend/.env` に設定します:

```bash
cat > .env << 'EOF'
VITE_USER_POOL_ID=<UserPoolId>
VITE_USER_POOL_CLIENT_ID=<UserPoolClientId>
VITE_EVENT_API_REALTIME_ENDPOINT=<EventApiRealtimeEndpoint>
VITE_EVENT_API_HTTP_ENDPOINT=<EventApiHttpEndpoint>
VITE_TRIGGER_URL=<TriggerFunctionUrl>
EOF
```

開発サーバーを起動:

```bash
npm run dev
```

http://localhost:3000 を開き、Sign Up → メール認証 → Sign In → プロンプト入力 → Enter でストリーミングが表示されます。

> メール認証を CLI でスキップする場合:
> ```bash
> aws cognito-idp admin-confirm-sign-up \
>   --user-pool-id <UserPoolId> \
>   --username <email> \
>   --profile <your-profile>
> ```

### AgentCore イメージの手動更新 (agent/ のコード変更時)

`agent/` のコードを変更した場合、CDK の再デプロイでイメージが更新されます:

```bash
npx cdk deploy -c stage=dev --profile <your-profile>
```

## クリーンアップ

```bash
npx cdk destroy -c stage=dev --profile <your-profile>
colima stop  # Colima を停止する場合
```

## ポイント

- **Event API は GraphQL スキーマ不要**: チャネルに JSON を POST するだけで WebSocket クライアントに即座に届きます
- **配信は IAM、購読は Cognito**: エージェントだけが配信でき、認証済みユーザーだけが購読できます
- **ストリーミングはバックグラウンドスレッド**: HTTP POST のレイテンシが Claude Code の処理をブロックしないようにしています
- **complete 前に全 publish スレッドを join**: TextBlock の配信完了を保証してから完了イベントを送信します
- **`_prompt_stream()` は辞書オブジェクトを yield**: `claude-agent-sdk` の `query()` に文字列を渡すと即終了するため、`{"type": "user", "message": {...}}` 形式で渡す必要があります
