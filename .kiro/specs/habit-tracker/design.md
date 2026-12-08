# 設計書（design.md）

本書は要件定義書（requirements.md）を実装可能な設計へ落とし込む。DynamoDB テーブル設計、API エンドポイント仕様、EventBridge Scheduler 定義、IAM 最小権限ポリシー、Discord Embed ビルダー、フロントエンド Repository 層をすべて明記する。

---

## 1. システム全体構成

```
[ブラウザ / Vanilla JS + ES Modules]
        │
        │  (APIモード) HTTPS / JSON
        ▼
[API Gateway HTTP API]
        │
        ▼
[AWS Lambda (Python 3.12)]  ── CRUD / 認証 / Webhookテスト
        │
        ▼
[DynamoDB (単一テーブル設計)]
        ▲
        │ 確定結果 / 通知済みフラグ
        │
[確定バッチ Lambda]  ◀── EventBridge Scheduler  cron(0 0 * * ? *)  TZ=Asia/Tokyo（毎日00:00）
[リマインド Lambda]  ◀── EventBridge Scheduler  cron(0 23 * * ? *) TZ=Asia/Tokyo（毎日23:00）
        │
        │ urllib.request（標準ライブラリ）
        ▼
[Discord Webhook]
```

Mock モードでは API Gateway 以降を使わず、フロントの `MockRepository` が LocalStorage 上でバックエンド相当の判定・疑似通知を再現する。

---

## 2. データモデル（DynamoDB 単一テーブル設計）

### 2.1 基本方針

- **単一テーブル設計**（テーブル名: `HabitTracker`）。関連エンティティを 1 ルーム配下にまとめ、`Query` で効率よく取得する。
- 課金モード: **`PROVISIONED`（プロビジョンド）**。常に無料枠（25 RCU / 25 WCU）に収めるため固定キャパシティを割り当てる（詳細は 11章コスト最適化）。
- すべての日付キーは JST の `YYYY-MM-DD`。タイムスタンプは UTC ISO 8601。
- **TTL**: 期限切れのメンバートークン等を自動削除するため、テーブルに TTL 属性 `ttl`（Unix 秒）を有効化する。

### 2.2 キースキーマ

| 属性 | 役割 |
| --- | --- |
| `PK`（パーティションキー, String） | エンティティのグルーピング。基本は `ROOM#<roomId>`。 |
| `SK`（ソートキー, String） | ルーム内のエンティティ種別・識別子。 |

### 2.3 エンティティ別アイテム設計

| エンティティ | PK | SK | 主な属性 |
| --- | --- | --- | --- |
| ルーム | `ROOM#<roomId>` | `META` | `roomId`, `name`, `inviteToken`, `blurEnabled`(bool), `notifyEnabled`(bool), `remindEnabled`(bool), `webhookUrl`(暗号化/サーバ内のみ), `webhookTail`(末尾4文字), `webhookConfigured`(bool), `solidarityStreak`(int), `createdAt` |
| メンバー | `ROOM#<roomId>` | `MEMBER#<memberId>` | `memberId`, `displayName`, `passcodeHash`, `passcodeSalt`, `role`(owner/member), `createdAt`, `authFailCount`, `authLockedUntil`, `passcodeVersion`(int) |
| メンバートークン | `ROOM#<roomId>` | `TOKEN#<memberId>#<tokenId>` | `memberId`, `tokenId`, `tokenHash`(トークン本体のハッシュ), `deviceLabel`(任意), `createdAt`, `lastUsedAt`, `expiresAt`(ISO), `ttl`(Unix秒=最終利用+90日), `passcodeVersion`(発行時点の版) |
| 習慣 | `ROOM#<roomId>` | `HABIT#<memberId>#<habitId>` | `habitId`, `memberId`, `name`, `type`(check/number), `target`(number型のみ, >0), `required`(bool), `archived`(bool), `order`, `createdAt` |
| 日次記録 | `ROOM#<roomId>` | `ENTRY#<date>#<memberId>#<habitId>` | `date`, `memberId`, `habitId`, `done`(bool), `value`(number), `note`(string), `updatedAt` |
| スキップ | `ROOM#<roomId>` | `SKIP#<date>#<memberId>` | `date`, `memberId`, `reason`, `createdAt`, `month`(`YYYY-MM`) |
| 日次確定結果 | `ROOM#<roomId>` | `RESULT#<date>` | `date`, `status`(all_done/has_incomplete), `streakAfter`(int), `incompleteMembers`(list), `doneMembers`(list), `skippedMembers`(list), `locked`(true), `confirmedAt`, `discordNotifiedAt`, `discordStatus`(sent/failed/skipped), `discordError` |

### 2.4 GSI（グローバルセカンダリインデックス）

| GSI 名 | パーティションキー | ソートキー | 用途 |
| --- | --- | --- | --- |
| `GSI1`（InviteTokenIndex） | `GSI1PK = TOKEN#<inviteToken>` | `GSI1SK = ROOM#<roomId>` | 招待トークンから対象ルームを引く（参加・閲覧の入口）。 |
| `GSI2`（ResultsByDateIndex） | `GSI2PK = DATE#<date>` | `GSI2SK = ROOM#<roomId>` | 確定バッチ・リマインドが「全ルームの対象日」を横断取得する。 |

- ルームアイテム（`META`）に `GSI1PK/GSI1SK` を付与。
- 確定対象を日付横断で引くため、各ルームの `META` に当日判定用の `GSI2PK = DATE#<当日JST>` を... ではなく、**バッチは `Scan` ではなく GSI2 を使って対象日のルームを引く設計**とする。具体的には、ルーム作成時/更新時に `META` へ `GSI2PK = ACTIVE`, `GSI2SK = ROOM#<roomId>` を持たせ、バッチは `GSI2PK = ACTIVE` を Query して全アクティブルームを取得する（ルーム数が小規模な友人利用を想定）。

> 補足: 友人グループ用途のためルーム総数は小さい前提。全ルーム列挙は `GSI2PK = ACTIVE` の Query（Scan 回避）で行う。将来ルーム数が大きくなる場合はシャーディング（`ACTIVE#<shard>`）で分散する拡張余地を残す。

### 2.5 代表的アクセスパターン

| # | 要求 | 操作 |
| --- | --- | --- |
| 1 | ルーム全体を取得（メンバー/習慣/当日記録） | `Query PK = ROOM#<roomId>`（SK の前方一致で種別分割） |
| 2 | 招待トークンからルーム特定 | `Query GSI1 GSI1PK = TOKEN#<token>` |
| 3 | 当日の記録のみ取得 | `Query PK = ROOM#<roomId> AND begins_with(SK, "ENTRY#<date>#")` |
| 4 | 日次結果（履歴/90日分） | `Query PK = ROOM#<roomId> AND begins_with(SK, "RESULT#")`（降順） |
| 5 | 全アクティブルーム列挙（バッチ） | `Query GSI2 GSI2PK = ACTIVE` |
| 6 | 当月スキップ回数 | `Query PK = ROOM#<roomId> AND begins_with(SK, "SKIP#")` → `month` でフィルタ、またはクライアント側集計 |
| 7 | あるメンバーの全トークン列挙（全端末ログアウト等） | `Query PK = ROOM#<roomId> AND begins_with(SK, "TOKEN#<memberId>#")` |

---

## 2.6 認証・メンバートークンのライフサイクル（長期運用設計）

1年以上の長期運用・複数端末併用・機種変更を想定し、以下を設計する。

### 認証の基本
- **パスコード**: 4桁。参加時に `passcodeSalt`（乱数）＋`passcodeHash`（例: PBKDF2/HMAC-SHA256 の標準ライブラリ実装）を保存。平文・ログ出力はしない。
- **レート制限**: メンバーの `authFailCount` を加算し、閾値（例: 連続5回）超過で `authLockedUntil`（例: 15分）までロック。成功で 0 にリセット。
- **権限区分**: `owner`（ルーム作成者）/ `member`（参加者）/ `viewer`（未参加・閲覧のみ）。**Webhook の登録/更新/削除・ルーム設定変更・テスト送信は owner のみ**、記録/習慣/スキップは本人 member のみ。`viewer`（＝ `X-Member-Token` 無効/未提示）からの編集系は一律 403（`VIEWER_READONLY` / `FORBIDDEN`）。

### メンバートークン（多端末・スライディング有効期限）
- **発行**: 参加・再認証・ルーム作成時に、各端末ごとに 1 本発行する。トークン本体（例: 256bit 乱数の base64url）はクライアントにのみ返し、サーバは `tokenHash`（SHA-256）だけを `TOKEN#<memberId>#<tokenId>` に保存する。
- **複数端末**: 1 メンバーにつき複数トークンを同時保持できる（スマホ・PC 併用、機種変更時の新規端末ログインで既存端末を弾かない）。別端末ログインは新しい `TOKEN#` アイテムを追加するだけで、既存トークンには影響しない。
- **スライディング有効期限**: 各トークンは `expiresAt = 最終利用 + 90日`、`ttl`（Unix 秒）を同値に設定。API 利用のたびに `lastUsedAt` と `expiresAt`/`ttl` を 90 日先へ延長（スライディング更新）。継続利用している限り切れず、1 年以上の運用でも失効しない。90 日放置したトークンは DynamoDB TTL で自動削除される。
- **検証**: `X-Member-Token` 受領時、`tokenHash` でアイテムを引き、`expiresAt` 未超過を確認。有効なら本人として扱い、同時にスライディング延長。無効/期限切れ/不存在は 401（`UNAUTHORIZED`）。

### フロント側のトークン保管（複数ルーム対応）
- LocalStorage に **`roomId` ごと**に保存する（キー例: `hst:token:<roomId>`）。複数ルームに参加してもトークンが上書きされない。
- 保存値: `{ memberId, memberToken, displayName, role }`。トークン本体はクライアント（＝本人の端末）にのみ存在し、サーバはそのハッシュしか持たない。

### サーバ側の秘匿保存（ハッシュ化徹底）
- **パスコード**: `passcodeSalt`（乱数）＋`passcodeHash`（PBKDF2-HMAC-SHA256, 十分な反復回数）で保存。平文は保存・ログ出力しない。
- **メンバートークン**: 発行した乱数トークン本体は保存せず、`tokenHash = SHA-256(token)` のみを `TOKEN#` アイテムに保存。検証時は受領トークンを同じく SHA-256 して突き合わせる。
- **Mock モード**でも同一方針（擬似ハッシュ関数で `passcodeHash`/`tokenHash` を保持し、平文を LocalStorage に残さない）とし、実装のズレをなくす。

### 運用メンテナンス機能
| 操作 | API / 挙動 |
| --- | --- |
| 401 時の再認証 | フロントは 401 を検知したら保存トークンを破棄し、再認証モーダル（`POST /rooms/{roomId}/auth`）へ誘導。成功で新トークンを `roomId` ごとに再保存。 |
| ログアウト（当該端末） | `DELETE /rooms/{roomId}/sessions/current` で現在のトークンアイテムを削除し、LocalStorage からも削除。 |
| ユーザー切替（同一端末） | 現在トークンを破棄し、別 member として再認証。`roomId` ごと保存のため他ルームは維持。 |
| 全端末からログアウト | `DELETE /rooms/{roomId}/sessions`（本人の全 `TOKEN#<memberId>#*` を削除）。自分のトークンのみ一括失効。 |
| パスコード変更（本人） | `PATCH /rooms/{roomId}/members/me/passcode`（現パスコード検証＋新パスコード）。`passcodeVersion` を +1 し、必要に応じ既存トークンを失効（＝全端末ログアウト）。 |
| パスコードリセット（owner） | `POST /rooms/{roomId}/members/{memberId}/passcode/reset`（owner のみ）。対象メンバーのパスコードを一時値へリセットし、そのメンバーの全トークンを失効。 |

---

## 3. API エンドポイント仕様（API Gateway HTTP API）

- ベースパス: `/`（ステージは SAM 既定）。
- 認証: 参加済み操作は **メンバートークン**（参加時に発行する短期トークン or `memberId` + パスコード検証由来のセッション）をヘッダ `X-Member-Token` で送る。閲覧は招待トークンのみで可。
- 返却は JSON。エラーは `{ "error": { "code": "...", "message": "..." } }`。

### 3.1 エンドポイント一覧

| メソッド | パス | 認証 | 概要 |
| --- | --- | --- | --- |
| `POST` | `/rooms` | 不要 | ルーム作成。招待トークン発行。作成者をオーナーとして参加。 |
| `GET` | `/rooms/{roomId}` | 任意 | ルーム情報取得（Webhook はマスク）。閲覧者も可。 |
| `GET` | `/rooms/by-token/{inviteToken}` | 不要 | 招待トークンからルーム概要（参加前の閲覧用）。 |
| `POST` | `/rooms/{roomId}/members` | 不要（参加） | メンバー参加（表示名＋4桁パスコード）。参加トークン返却。 |
| `POST` | `/rooms/{roomId}/auth` | 不要 | 既存メンバーの再認証（memberId＋パスコード）→ メンバートークン。 |
| `DELETE` | `/rooms/{roomId}/sessions/current` | メンバー | 当該端末のログアウト（現トークン失効）。 |
| `DELETE` | `/rooms/{roomId}/sessions` | メンバー | 全端末からログアウト（自分の全トークン失効）。 |
| `PATCH` | `/rooms/{roomId}/members/me/passcode` | 本人 | パスコード変更（現パスコード検証＋新パスコード）。 |
| `POST` | `/rooms/{roomId}/members/{memberId}/passcode/reset` | オーナー | 他メンバーのパスコードリセット＋全トークン失効。 |
| `GET` | `/rooms/{roomId}/habits` | 任意 | 習慣一覧（メンバー別）。 |
| `POST` | `/rooms/{roomId}/habits` | メンバー | 習慣作成。 |
| `PATCH` | `/rooms/{roomId}/habits/{habitId}` | 本人 | 習慣編集・アーカイブ。 |
| `GET` | `/rooms/{roomId}/entries?date=YYYY-MM-DD` | 任意 | 指定日の記録一覧。 |
| `PUT` | `/rooms/{roomId}/entries/{habitId}?date=YYYY-MM-DD` | 本人 | 当日記録の更新（確定済みは 409）。 |
| `POST` | `/rooms/{roomId}/skips` | 本人 | 当日スキップ（月2回・理由必須、確定済みは 409）。 |
| `GET` | `/rooms/{roomId}/results?from=&to=` | 任意 | 日次確定結果の履歴。 |
| `GET` | `/rooms/{roomId}/analytics` | 任意 | 90日ヒートマップ・曜日別達成率の集計。 |
| `PATCH` | `/rooms/{roomId}/settings` | オーナー | ルーム設定更新（ぼかし/通知ON・OFF/リマインドON・OFF）。 |
| `PUT` | `/rooms/{roomId}/webhook` | オーナー | Webhook URL 登録・更新（厳密バリデーション）。 |
| `DELETE` | `/rooms/{roomId}/webhook` | オーナー | Webhook 削除。 |
| `POST` | `/rooms/{roomId}/webhook/test` | オーナー | テスト Embed 送信。 |

> **認証の統一ルール**: Webhook の `PUT/DELETE/test`・`PATCH .../settings` はいずれも **owner のみ**。有効な `X-Member-Token` を持たない閲覧（viewer）状態からの編集系・設定系・Webhook 系リクエストは一律で拒否する（owner 権限不足は 403 `FORBIDDEN`、トークン無効は 401、viewer の編集試行は 403 `VIEWER_READONLY`）。

### 3.2 主要リクエスト/レスポンス例

**POST /rooms**
```json
// req
{ "roomName": "朝活部", "ownerDisplayName": "たろう", "passcode": "1234" }
// res 201
{ "roomId": "r_xxx", "inviteToken": "t_xxxxxxxx", "inviteUrl": "?room=t_xxxxxxxx",
  "member": { "memberId": "m_xxx", "displayName": "たろう", "role": "owner" },
  "memberToken": "mt_xxx" }
```

**GET /rooms/{roomId}**（Webhook はマスク）
```json
{ "roomId": "r_xxx", "name": "朝活部",
  "settings": { "blurEnabled": true, "notifyEnabled": true, "remindEnabled": true },
  "webhookConfigured": true, "webhookTail": "...****abcd",
  "solidarityStreak": 7,
  "members": [ { "memberId": "m_xxx", "displayName": "たろう", "role": "owner" } ] }
```

**PUT /rooms/{roomId}/entries/{habitId}?date=2026-12-08**
```json
// req
{ "done": true, "value": 30, "note": "ランニング30分" }
// res 200 または、確定済みなら 409
{ "error": { "code": "LOCKED", "message": "この日付は確定済みのため変更できません" } }
```

**PUT /rooms/{roomId}/webhook**
```json
// req
{ "webhookUrl": "https://discord.com/api/webhooks/123/abc" }
// res 200
{ "webhookConfigured": true, "webhookTail": "...****c" }
// 不正形式 res 400
{ "error": { "code": "INVALID_WEBHOOK_URL", "message": "Discord Webhook URL の形式が不正です" } }
```

### 3.3 エラーコード

| HTTP | code | 意味 |
| --- | --- | --- |
| 400 | `INVALID_WEBHOOK_URL` / `VALIDATION_ERROR` | 入力不正 |
| 401 | `UNAUTHORIZED` | 認証失敗 |
| 403 | `FORBIDDEN` / `VIEWER_READONLY` | 閲覧者の操作、権限不足 |
| 404 | `NOT_FOUND` | ルーム等が存在しない |
| 409 | `LOCKED` / `SKIP_LIMIT_EXCEEDED` | 確定済みロック／スキップ上限 |
| 429 | `RATE_LIMITED` | 認証総当たり緩和 |
| 500 | `INTERNAL` | サーバ内部エラー |

---

## 4. 00:00 判定ロジック（確定バッチ）

### 4.1 入力と対象日

- 起動時刻は 00:00（JST）。**対象日（targetDate）= 起動時刻の JST 日付の前日**（例: 12/09 00:00 起動 → 対象 `2026-12-08`）。
- 冪等性: `RESULT#<targetDate>` が既に存在し `locked == true` のルームはスキップ（再計算しない）。

### 4.2 メンバー単位の判定

あるメンバーが「当日の必須習慣をすべて満たした」とは:

- 当日にスキップが成立している → **達成相当（skipped）**。
- そうでなければ、当該メンバーの **アーカイブされていない required=true の習慣すべて**について:
  - チェック型: `done == true`
  - 数値目標型: `value >= target`
  - 上記を全て満たせば達成（done）、1つでも欠ければ未達成（incomplete）。
- 必須習慣が 0 件のメンバーは「達成」とみなす（未達成要因にしない）。

### 4.3 ルーム単位の判定

- 全メンバーが `done` または `skipped` → `status = all_done`、`solidarityStreak += 1`。
- 1人でも `incomplete` → `status = has_incomplete`、`solidarityStreak = 0`。
- `incompleteMembers` には各未達成メンバーの `displayName` と「未達成だった必須習慣名の配列」を格納。
- `doneMembers` / `skippedMembers`（スキップは理由付き）も格納。

### 4.4 ロック

- `RESULT#<date>` 保存時に `locked = true` を付与。
- 記録更新系 API（`PUT entries` / `POST skips`）は、対象日に `RESULT` が存在するか確認し、存在すれば 409 を返す。

### 4.5 通知連携（冪等）

1. `RESULT` を保存（`discordNotifiedAt` 未設定）。
2. 通知ON かつ Webhook 設定済みなら Embed を送信。
3. 成功時に `discordNotifiedAt`（UTC ISO）, `discordStatus=sent` を条件付き更新（`attribute_not_exists(discordNotifiedAt)`）。
4. 失敗時は `discordStatus=failed`, `discordError` を記録し、**次のルームへ継続**。

---

## 5. Discord Embed ビルダー設計

### 5.1 Discord 制限（送信前に必ず満たす）

| 項目 | 上限 |
| --- | --- |
| content | 2000 文字 |
| embeds 数 | 10 |
| embed 合計（全テキスト合算） | 6000 文字 |
| title | 256 文字 |
| description | 4096 文字 |
| field 数 | 25 |
| field name | 256 文字 |
| field value | 1024 文字 |

### 5.2 ビルダー関数（Python / JS 双方で同一ロジック）

- `build_all_done_embed(room, result)` → 緑 `0x22c55e`
  - title: `✅ 全員達成！（<date>）`
  - description: `連帯ストリーク **<n>日** 継続中 🔥`
  - fields: メンバーごとの達成サマリー、スキップ者（理由）
  - url/footer: ルームへのリンク
- `build_incomplete_embed(room, result)` → 赤 `0xef4444`
  - title: `⚠️ 未達成あり（<date>）`
  - description: 連帯ストリークは 0 にリセットされた旨
  - fields: 未達成メンバー名＋未達成だった必須習慣リスト、達成済みメンバー一覧、ルームへのリンク
- `build_reminder_embed(room, incompleteMembers)` → 黄 `0xf59e0b`
  - title: `⏰ 残り1時間！（<date>）`
  - description: 未達成メンバー名、締め切り（00:00 JST）
- `build_test_embed(room)` → 任意色のテスト通知

### 5.3 文字数・フィールド数対策（共通ルール）

- 各文字列は代入前に `truncate(text, limit)`（末尾を `…` に置換）で切り詰める。
- fields が 25 を超える場合は、メンバーを 1 フィールドにまとめ（複数行化）集約する。
- embed 合計が 6000 文字に近づく場合は、サマリーを要約表示に切替（人数のみ＋代表例）。
- ペイロード全体は `{ "embeds": [ ... ] }` 形式。content は使わず embeds のみ。

### 5.4 送信（確定バッチ・リマインド）

- Python 標準 `urllib.request` で `POST`、`Content-Type: application/json`、**タイムアウト（例: 5秒）を必ず指定**。
- **リダイレクトの自動追従を無効化**する（`HTTPRedirectHandler` をオーバーライドして 3xx をエラー化した `OpenerDirector` を使う）。想定外ホストへの誘導や SSRF 的な挙動を防ぐ。
- 4xx/5xx/タイムアウト/リダイレクトは例外として捕捉し、該当ルームを `failed` 記録して**他ルームの処理を止めずに継続**。

---

## 6. EventBridge Scheduler 定義

SAM テンプレート上で `AWS::Scheduler::Schedule` を 2 つ定義する。タイムゾーンは `ScheduleExpressionTimezone: Asia/Tokyo`。

| スケジュール | 式 | ターゲット |
| --- | --- | --- |
| 確定バッチ | `cron(0 0 * * ? *)` TZ=`Asia/Tokyo` | 確定バッチ Lambda |
| リマインド | `cron(0 23 * * ? *)` TZ=`Asia/Tokyo` | リマインド Lambda |

- `FlexibleTimeWindow: { Mode: "OFF" }`（定刻起動）。
- スケジューラ用 IAM ロール（`AssumeRole: scheduler.amazonaws.com`）が対象 Lambda の `lambda:InvokeFunction` のみを許可。

---

## 7. IAM 最小権限ポリシー

### 7.1 API Lambda 実行ロール
- DynamoDB: 自テーブル（`HabitTracker`）と GSI に対する `GetItem/PutItem/UpdateItem/DeleteItem/Query/BatchWriteItem` のみ。`Resource` はテーブル ARN と `.../index/*` に限定。
- CloudWatch Logs: 自ロググループへの `CreateLogStream/PutLogEvents`。

### 7.2 確定バッチ / リマインド Lambda 実行ロール
- DynamoDB: 同テーブルの `Query/GetItem/PutItem/UpdateItem` のみ。
- アウトバウンド HTTPS（Discord）はネットワーク egress のみ（追加 IAM 不要）。
- Logs: 自ロググループのみ。

### 7.3 Scheduler 実行ロール
- `lambda:InvokeFunction` を **対象 2 関数の ARN に限定**。
- 信頼ポリシー: `scheduler.amazonaws.com`。

> すべてのロールで `*` リソースのワイルドカード権限を避け、テーブル/関数の ARN へ限定する。

---

## 8. フロントエンド Repository 層設計

### 8.1 インターフェース

`src/js/repository/Repository.js` に抽象インターフェース（JSDoc で型定義）を置く。主なメソッド:

```
createRoom(input)                         getRoom(roomId)
getRoomByToken(inviteToken)               joinRoom(roomId, {displayName, passcode})
authMember(roomId, {memberId, passcode})  listHabits(roomId)
createHabit(roomId, habit)                updateHabit(roomId, habitId, patch)
getEntries(roomId, date)                  putEntry(roomId, habitId, date, entry)
createSkip(roomId, {date, reason})        getResults(roomId, range)
getAnalytics(roomId)                      updateSettings(roomId, settings)
putWebhook(roomId, url)                   deleteWebhook(roomId)
testWebhook(roomId)                       runDailyJudgeNow(roomId)   // Mock専用
logout(roomId)                            logoutAll(roomId)
changePasscode(roomId, {current, next})   resetPasscode(roomId, memberId)  // owner
```

トークン保管（`roomId` ごとに LocalStorage へ）と 401 時の再認証誘導は Repository 層内で共通に扱う。

### 8.2 実装

- `MockRepository`（`src/js/repository/MockRepository.js`）
  - LocalStorage キー: `hst:db`（全データの JSON）。
  - 擬似複数ユーザー: `memberId` 切替で別メンバーとして振る舞う。
  - `runDailyJudgeNow`: 共通判定ロジック（`src/js/core/judge.js`）で DailyResult を生成し、Discord ペイロードはプレビュー用に保存（実送信しない）。
  - Webhook テスト: Embed JSON を生成してプレビュー領域へ返す。
- `ApiRepository`（`src/js/repository/ApiRepository.js`）
  - `fetch` で HTTP API を呼ぶ。`baseUrl` と `memberToken` を保持。
- `getRepository()`（`src/js/repository/index.js`）
  - `config.js` の `MODE`（`"mock"` | `"api"`）で実装を選択。

### 8.3 共通コア（モード非依存・テスト対象）

`src/js/core/` に、バックエンドと同じロジックを JS で持つ（二重実装だが Mock の正当性を担保）。
- `judge.js`: 00:00 判定ロジック（4章と同一仕様）。
- `embed.js`: Discord Embed ビルダー（5章と同一仕様）。
- `validate.js`: Webhook URL バリデーション（`discord.com`/`discordapp.com`）。
- `date.js`: JST 日付計算・前日算出・カウントダウン。

#### 共通テストケース JSON（Python / JS のズレ防止）

Python と JS の二重実装がロジック上ズレないことを保証するため、**言語非依存の共通テストケース JSON** を 1 つ用意する。

- 置き場所: `shared/testcases/` 配下（例: `judge_cases.json`, `embed_cases.json`, `validate_cases.json`）。
- 形式: 各ケースは `{ "name": "...", "input": {...}, "expected": {...} }`。エッジケースを網羅する（全員達成 / 未達成あり / スキップ混在 / 必須0件 / 数値境界 `value == target` / fields 25 超の集約 / embed 6000 文字超の切り詰め / Webhook URL 正常・異常各種）。
- `pytest`（`backend/tests/test_shared_cases.py`）と `node:test`（`frontend/test/shared_cases.test.js`）の **両方が同じ JSON を読み込み**、同一入力に対して同一期待値を検証する。これにより片方の実装だけ変更した際にテストが落ち、ズレを検知できる。

### 8.4 UI 構成（抜粋）

- `index.html`: ルーム作成/参加の入口、ルーム画面（一覧比較・カウントダウン）、習慣管理、設定（Discord/ぼかし/通知）、結果発表ボード、履歴・ヒートマップ、Mock デバッグパネル。
- CSS: `[hidden] { display: none !important; }` を基底に、モーダル/タブ切替は `hidden` 属性で制御。
- モーダル: Esc キー・背景（オーバーレイ）クリックで close。フォーカストラップ。

---

## 9. ディレクトリ構成（予定）

```
/projects/sandbox/
├─ .kiro/specs/habit-tracker/{requirements,design,tasks}.md
├─ README.md
├─ template.yaml                      # AWS SAM
├─ shared/
│  └─ testcases/                      # 言語非依存の共通テストケース JSON
│     ├─ judge_cases.json  embed_cases.json  validate_cases.json
├─ backend/
│  ├─ src/
│  │  ├─ common/                      # 共通ロジック（判定/Embed/検証/日付/DBアクセス/認証）
│  │  │  ├─ judge.py  embed.py  validate.py  dates.py  db.py  auth.py  responses.py
│  │  ├─ api/handler.py               # HTTP API ルーター
│  │  ├─ batch/confirm.py             # 00:00 確定バッチ
│  │  ├─ batch/notify.py              # Discord 送信（urllib）
│  │  └─ batch/remind.py              # 23:00 リマインド
│  ├─ tests/                          # pytest
│  │  ├─ test_dates.py  test_judge.py  test_embed.py  test_validate.py
│  │  ├─ test_lock.py  test_confirm.py  test_notify.py  test_shared_cases.py
│  └─ requirements-dev.txt
└─ frontend/
   ├─ index.html  styles.css
   ├─ src/js/
   │  ├─ config.js                    # MODE と API ベース URL（環境ごとに切替）
   │  ├─ config.sample.js             # 配布用サンプル
   │  ├─ app.js
   │  ├─ core/{judge,embed,validate,date}.js
   │  ├─ repository/{Repository,MockRepository,ApiRepository,index}.js
   │  └─ ui/...
   └─ test/                           # node:test
      ├─ date.test.js  judge.test.js  embed.test.js  validate.test.js
      └─ shared_cases.test.js
```

---

## 10. 主要な設計判断（トレードオフ）

1. **単一テーブル設計 vs 複数テーブル**: 友人用途の小規模・関連取得の多さから単一テーブルを採用。1 ルームを 1 パーティションにまとめ Query を単純化。
2. **全ルーム列挙に Scan を使わない**: `GSI2PK = ACTIVE` の Query で列挙。将来のスケール時はシャード化で拡張。
3. **コアロジックの二重実装（Python / JS）**: Mock モードを AWS 非依存で正しく動かすため、判定・Embed・検証を両言語に持つ。両者を同一仕様・同一テストケースで担保する。
4. **パスコード認証**: 簡易な本人確認が目的。ソルト付きハッシュ＋失敗レート制限で「なりすまし防止」の要件を満たす（本格的な ID 基盤は非目標）。
5. **Webhook URL の秘匿**: サーバ内のみ保持し、フロントには末尾マスクのみ返す。
6. **トークンのスライディング更新 vs 固定期限**: 長期運用・多端末のため、固定期限ではなく「最終利用+90日」のスライディング方式を採用。DynamoDB TTL で放置トークンを自動削除し、ストレージも無料枠内に保つ。

---

## 11. コスト最適化（AWS 常時無料枠に収める設計）

1 年以上を無料枠内で運用することを必須要件とし、固定費が発生するリソースを一切使わない。

### 11.1 DynamoDB（常時無料枠: 25 RCU / 25 WCU / 25GB）
- 課金モードは **`PROVISIONED`**。テーブル本体＋GSI1＋GSI2 の合計キャパシティを **25 RCU / 25 WCU 以下**に固定する。

  | 対象 | ReadCapacityUnits | WriteCapacityUnits |
  | --- | --- | --- |
  | テーブル本体 | 5 | 5 |
  | GSI1（InviteToken） | 5 | 5 |
  | GSI2（Active/Results） | 5 | 5 |
  | **合計** | **15** | **15** |

  → 合計 15/15 で上限 25/25 に収まる（GSI2 にも余裕を持たせた固定値）。Auto Scaling は使わない（固定値）。
- **PITR（継続的バックアップ）は無効**（`PointInTimeRecoverySpecification: Enabled=false`）。
- TTL（`ttl` 属性）を有効化（期限切れトークンの自動削除。削除は WCU を消費しないため無料）。
- GSI の射影は必要属性のみ（`KEYS_ONLY` または `INCLUDE`）にしてストレージ・WCU を抑える。

### 11.2 Lambda（常時無料枠: 100万リクエスト / 40万 GB秒 月）
- アーキテクチャは **`arm64`**（Graviton、単価が安い）。
- メモリは **128MB〜256MB**（API/バッチとも軽量処理のため 256MB を上限目安）。
- タイムアウトは短め（API 10秒、バッチ 30秒程度）。
- CloudWatch Logs の **`RetentionInDays: 14`** を各ロググループに明示設定（無期限保持による従量課金を防ぐ）。

### 11.3 API Gateway（HTTP API 常時無料枠は無いが従量・低単価）
- **スロットリング上限**をステージに設定: `RateLimit: 10`（req/s）/ `BurstLimit: 20`。無限ループ・誤用による意図しない課金を防止。
- アクセスログは必要最小限（詳細ログは既定でオフ、過剰な Logs 課金を回避）。

### 11.4 使用しない（固定費）リソース
- **Secrets Manager**（シークレットごとに月額）→ 使わない。Webhook URL は DynamoDB に保存（フロントへはマスクのみ）。
- **KMS カスタマー管理キー（CMK）** → 使わない。保存時暗号化は DynamoDB 既定の AWS 所有キー（無料）に委ねる。
- **NAT Gateway / VPC エンドポイント** → 使わない。Lambda は VPC 外に配置し、Discord への egress はパブリック経路（無料）で行う。

### 11.5 フロントエンドのホスティング
- フロントは **GitHub Pages 等の無料静的ホスティング**で配信可能にする。
- API のベース URL は `frontend/src/js/config.js` に集約し、環境（local / 本番）ごとに値を切り替えられる構造にする（`config.sample.js` を同梱）。Mock モードでは API を一切呼ばないため、静的ホスティングのみで全機能を体験できる。

### 11.6 コスト要件の検証観点
- `template.yaml` の DynamoDB 合計キャパシティが 25/25 以下であること。
- すべての Lambda が `arm64` かつ `MemorySize <= 256`、全ロググループに `RetentionInDays: 14`。
- HTTP API ステージにスロットリング設定が存在すること。
- テンプレートに Secrets Manager / CMK / NAT Gateway リソースが存在しないこと。
