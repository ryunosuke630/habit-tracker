# 連帯習慣トラッカー（Habit Solidarity Tracker）

友人グループで毎日の習慣を並べて共有し、毎日 **00:00（JST）** に「全員達成したか／未達成メンバーは誰か」を自動判定して、アプリ上での結果発表と **Discord への自動通知**を行う Web アプリです。

- **フロントエンド**: HTML / CSS / Vanilla JS（ES Modules、フレームワーク不使用）
- **バックエンド**: AWS SAM（API Gateway HTTP API / Lambda Python 3.12 / DynamoDB / EventBridge Scheduler）
- **ローカル開発**: フロントの Repository 層で「Mock モード（LocalStorage）」と「API モード（AWS 接続）」を切替
- **コスト**: 1 年以上を **AWS 常時無料枠**内で運用できる構成

> 仕様の詳細は `.kiro/specs/habit-tracker/`（requirements.md / design.md / tasks.md）を参照してください。

---

## ディレクトリ構成

```
.
├─ template.yaml              # AWS SAM テンプレート
├─ backend/                   # バックエンド（Python）
│  ├─ src/
│  │  ├─ common/              # 判定・Embed・検証・日付・DB・認証・サービス
│  │  ├─ api/handler.py       # HTTP API ルーター（Lambda）
│  │  └─ batch/               # confirm(00:00) / remind(23:00) / notify(Discord送信)
│  └─ tests/                  # pytest
├─ frontend/                  # フロントエンド（静的・GitHub Pages 等で配信可）
│  ├─ index.html  styles.css
│  ├─ src/js/                 # core / repository / ui / config.js
│  └─ test/                   # node:test
└─ shared/testcases/          # Python・JS 共通のテストケース JSON
```

---

## 1. ローカルで試す（Mock モード・AWS 不要）

Mock モードでは LocalStorage だけで全機能（ルーム作成・習慣記録・00:00 擬似確定・Discord Embed プレビュー）を体験できます。実際の Discord 送信は行わず、送信内容をプレビュー表示します。

```bash
cd frontend
python3 -m http.server 8000
# ブラウザで http://localhost:8000/ を開く
```

1. トップの「ルームを作成する」または「サンプルルームを生成」。
2. 習慣を追加し、チェック／数値／一言メモを記録。
3. 「結果発表」タブの「00:00 を今すぐ擬似実行」で判定を確認。
4. 「Discord」タブで Webhook URL を登録し、「テスト通知を送る」で Embed プレビューを確認。

`frontend/src/js/config.js` の `MODE` が `"mock"` の間は Mock モードです。

---

## 2. Discord Webhook の取得手順

1. 通知したい Discord サーバーで、対象チャンネルの「⚙️ 設定（チャンネルの編集）」を開く。
2. 「連携サービス（Integrations）」→「ウェブフック（Webhooks）」を開く。
3. 「新しいウェブフック」を作成し、名前と投稿先チャンネルを設定。
4. 「ウェブフック URL をコピー」を押す。URL は次の形式です。
   - `https://discord.com/api/webhooks/<ID>/<トークン>`
5. この URL をアプリの「Discord」タブ（ルーム設定）に貼り付けて保存します。

> セキュリティ上、登録後はサーバ側に URL を保持し、取得 API では末尾マスク（例: `...****abcd`）のみを返します。URL 全文はフロントに返しません。

---

## 3. AWS へのデプロイ（API モード）

### 前提

- [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) と AWS 認証情報が設定済みであること。
- デプロイ先リージョンは任意（例: `ap-northeast-1` 東京）。

### 手順

```bash
# リポジトリのルートで実行
sam build

sam deploy --guided
```

`--guided` では対話的に以下を設定します（初回のみ。以後は `samconfig.toml` に保存）。

- **Stack Name**: 例 `habit-tracker`
- **AWS Region**: 例 `ap-northeast-1`
- **Parameter Stage**: 既定 `$default`（URL にステージのパスが付きません）
- **Parameter CorsAllowOrigin**: フロントの公開 URL（例: `https://<user>.github.io`）。検証時は `*` でも可。
- **Confirm changes before deploy**: お好みで
- **Allow SAM CLI IAM role creation**: `Y`（最小権限ロールを作成します）

デプロイ完了後、出力（Outputs）の **`ApiBaseUrl`** を控えてください。フロントの接続設定で使います。

### デプロイされるもの

- DynamoDB テーブル `HabitTracker`（PROVISIONED・本体 5/5・GSI1 5/5・GSI2 5/5＝合計 15/15、PITR 無効、TTL 有効）
- Lambda 3 本（API / 確定バッチ / リマインド、いずれも **arm64・メモリ 256MB**）
- CloudWatch Logs ロググループ（保持 **14 日**）
- HTTP API（スロットリング **RateLimit 10 / BurstLimit 20**）
- EventBridge Scheduler 2 本（**Asia/Tokyo** で `00:00` 確定・`23:00` リマインド）

### 削除（課金を完全に止める）

```bash
sam delete
```

---

## 4. フロントエンドの接続設定

`frontend/src/js/config.js` を編集します（`config.sample.js` を参考に）。

```js
export const config = {
  // "mock" = LocalStorage のみ / "api" = AWS バックエンドに接続
  MODE: "api",
  // sam deploy の Outputs.ApiBaseUrl を貼り付ける（末尾スラッシュなし）
  API_BASE_URL: "https://xxxxxxxxxx.execute-api.ap-northeast-1.amazonaws.com",
};
```

- `MODE` を `"api"` にすると、すべてのデータ操作が AWS バックエンドへ向きます。
- `config.js` はリポジトリに含まれます（Mock で即動作し、GitHub Pages でも参照されるため）。秘匿情報は入れないでください。
- `APP_BASE_URL`（Discord Embed 内「ルームへのリンク」の基底）は、config.js 内で**現在ページの URL から自動計算**されます。GitHub Pages のサブパス（`https://<user>.github.io/<repo>/`）でも正しいリンクになります。

### GitHub Pages で公開する（GitHub Actions 自動デプロイ）

本リポジトリには `.github/workflows/pages.yml` を同梱しています。`main` への push（`frontend/**` 変更時）で `frontend/` 配下が自動的に GitHub Pages へ公開されます。

初回のみ、リポジトリ側で以下の設定が必要です。

1. GitHub の **Settings → Pages** を開く。
2. **Build and deployment → Source** を **「GitHub Actions」** に設定する。
3. `main` に push（またはワークフローを手動実行）すると公開されます。
4. 公開 URL: `https://<user>.github.io/<repo>/`（例: `https://ryunosuke630.github.io/habit-tracker/`）。

> アセット（CSS/JS）はすべて相対パスのため、サブパス URL でも読み込みが崩れません。

---

## 5. テスト

Python（バックエンド）と JS（フロント）の両方に、判定ロジック・確定ロック・Discord Embed ビルダー・Webhook URL バリデーションのユニットテストがあります。判定ロジックは `shared/testcases/*.json` を Python・JS 双方で読み込み、実装のズレを防いでいます。

```bash
# バックエンド（pytest）
cd backend
pip install -r requirements-dev.txt
python -m pytest

# フロントエンド（node:test, Node 18+ 同梱のテストランナー）
cd frontend
node --test
```

---

## 6. 主な機能

- **ルーム共有**: 推測困難なトークン付き招待リンク（`?room=<token>`）。閲覧専用モード対応。
- **認証**: 表示名＋4桁パスコード（サーバはソルト付きハッシュで保存）。多端末対応・90 日スライディング有効期限・全端末ログアウト・パスコード変更/リセット。
- **習慣管理**: チェック型／数値目標型、必須／任意、一言メモ。アーカイブ可。
- **BeReal 風ぼかし**: 自分が必須習慣を達成するまで他メンバーのメモをぼかす。
- **公認スキップ券**: 月 2 回まで、理由付きで当日をスキップ（連帯ストリーク維持）。
- **00:00 自動確定**: 全員達成で連帯ストリーク +1、未達成ありで 0 リセット。確定後はロック（変更不可）。
- **Discord 通知**: 全員達成（緑）／未達成あり（赤）／23:00 リマインド（黄）の Embed。冪等送信・失敗時も他ルーム継続。
- **分析**: 日次リザルト履歴、曜日別達成率。

---

## 7. セキュリティ・コストの要点

- パスコードはソルト付きハッシュ、メンバートークンは SHA-256 ハッシュで保存（平文を保存しない）。
- Discord 送信はリダイレクト自動追従を無効化し、タイムアウトを設定。
- IAM は最小権限（各 Lambda は自テーブル・自 index・自ロググループのみ）。
- Secrets Manager / KMS カスタマー管理キー / NAT Gateway など固定費リソースは不使用。
