# 実装計画（tasks.md）

本計画は requirements.md / design.md に基づく。各タスクはコードの記述・修正・テストに閉じた作業で構成し、段階的に積み上げる。チェックボックスは進捗管理用。各タスク末尾の「要件」は requirements.md の受け入れ基準番号を指す。

---

## フェーズ A: プロジェクト基盤

- [x] 1. リポジトリのディレクトリ構成を作成する
  - `backend/`（`src/common`, `src/api`, `src/batch`, `tests`）、`frontend/`（`src/js/{core,repository,ui}`, `test`）、`shared/testcases/` の雛形を作成
  - ルート `README.md` のプレースホルダ、`.gitignore` を作成
  - _要件: 5.4_

- [x] 1b. 共通テストケース JSON を作成する
  - `shared/testcases/{judge_cases,embed_cases,validate_cases}.json` にエッジケース（全員達成/未達成あり/スキップ混在/必須0件/数値境界/フィールド25超/文字数超/URL正異常）を `{name,input,expected}` 形式で定義
  - pytest・node:test の双方が読み込む単一ソースとする
  - _要件: 5.4-3（Python/JS ズレ防止）_

---

## フェーズ B: バックエンド共通ロジック（テスト駆動の中核）

- [x] 2. 日付ユーティリティ（JST）を実装する
  - `backend/src/common/dates.py`: JST 現在日付、前日算出（`target_date_from_jst_midnight`）、`YYYY-MM`（月）算出、ISO(UTC) 生成
  - _要件: 1.2 全体前提, 3-1_

- [x] 3. Webhook URL バリデーションを実装する
  - `backend/src/common/validate.py`: `discord.com/api/webhooks/` と `discordapp.com/api/webhooks/` のみ許可、ID/トークン構造チェック、末尾マスク生成関数
  - _要件: 4-2, 4-3_

- [x] 4. 00:00 判定ロジックを実装する
  - `backend/src/common/judge.py`: メンバー判定（check/number・必須のみ・スキップ達成相当・必須0件は達成）、ルーム判定（all_done/has_incomplete）、ストリーク増減、`incompleteMembers`/`doneMembers`/`skippedMembers` 構築
  - _要件: 2-4, 2-7, 3-2, 3-3_

- [x] 5. Discord Embed ビルダーを実装する
  - `backend/src/common/embed.py`: 全員達成（緑 0x22c55e）/未達成あり（赤 0xef4444）/リマインド（黄 0xf59e0b）/テスト Embed、`truncate` と fields 集約による文字数・フィールド数上限対策
  - _要件: 4-6, 4-7, 4-10, 4-11_

- [x] 6. 共通ロジックの pytest を作成し全通過を確認する
  - `tests/test_dates.py`, `test_validate.py`, `test_judge.py`（全員達成/未達成あり/スキップ混在/必須0件/数値境界）, `test_embed.py`（色・文字数制限・フィールド25超の集約）
  - `pytest` 実行で全通過
  - _要件: 5.4-3, 2-4, 2-7, 3-2, 3-3, 4-2, 4-6, 4-7, 4-10_

---

## フェーズ C: バックエンド データ層・認証

- [x] 7. DynamoDB アクセス層を実装する
  - `backend/src/common/db.py`: 単一テーブル CRUD、キー組み立て（`ROOM#`, `MEMBER#`, `HABIT#`, `ENTRY#`, `SKIP#`, `RESULT#`）、GSI1（トークン）/GSI2（ACTIVE 列挙）Query
  - _要件: 1-1, 3-6_

- [x] 8. 認証・トークン・レート制限を実装する
  - `backend/src/common/auth.py`: 招待トークン生成（暗号学的乱数）、パスコードのソルト付きハッシュ化・検証、メンバートークン発行（端末ごと・ハッシュ保存）、スライディング有効期限（最終利用+90日）と TTL 設定、トークン検証と延長、多端末同時保持、認証失敗カウントとロック
  - _要件: 1-1, 1-2, 1-5, 1-6, 1-8, 1-9, 1-10, 4.1-1, 4.1-2_

- [x] 9. 共通レスポンス/例外ハンドリングを実装する
  - `backend/src/common/responses.py`: JSON 整形、エラーコード（LOCKED/VIEWER_READONLY/SKIP_LIMIT_EXCEEDED 等）、HTTP ステータスマッピング
  - _要件: 3-4, 2-6, 1-4_

---

## フェーズ D: バックエンド API ハンドラ

- [x] 10. ルーム作成・取得・トークン参照を実装する
  - `POST /rooms`, `GET /rooms/{roomId}`（Webhook マスク）, `GET /rooms/by-token/{inviteToken}`
  - _要件: 1-1, 1-3, 4-3_

- [x] 11. メンバー参加・再認証・閲覧専用制御を実装する
  - `POST /rooms/{roomId}/members`, `POST /rooms/{roomId}/auth`、未参加（閲覧者）には編集系・設定系・Webhook 系を 401/403 で統一的に拒否
  - _要件: 1-2, 1-4, 1-5, 1-7_

- [x] 11b. セッション運用・パスコード管理 API を実装する
  - `DELETE .../sessions/current`（当該端末ログアウト）, `DELETE .../sessions`（全端末ログアウト）, `PATCH .../members/me/passcode`（本人変更）, `POST .../members/{memberId}/passcode/reset`（owner リセット）、401 再認証の前提整備
  - _要件: 1-11_

- [x] 12. 習慣 CRUD を実装する
  - `GET/POST /rooms/{roomId}/habits`, `PATCH .../habits/{habitId}`（編集・アーカイブ、本人のみ）
  - _要件: 2-1, 2-2_

- [x] 13. 記録更新と確定ロックを実装する
  - `GET /rooms/{roomId}/entries`, `PUT .../entries/{habitId}`（本人・締め切り前のみ）、確定済みは 409 LOCKED
  - _要件: 2-3, 3-4_

- [x] 14. スキップ機能を実装する
  - `POST /rooms/{roomId}/skips`（当月2回上限・理由必須、確定済みは 409）
  - _要件: 2-6, 2-7, 2-8, 3-4_

- [x] 15. 結果履歴・分析 API を実装する
  - `GET /rooms/{roomId}/results`, `GET .../analytics`（90日ヒートマップ・曜日別達成率）
  - _要件: 3-6_

- [x] 16. ルーム設定・Webhook 管理・テスト送信 API を実装する
  - `PATCH .../settings`（ぼかし/通知/リマインド）, `PUT/DELETE .../webhook`, `POST .../webhook/test`
  - **設定・Webhook 系は owner のみ**。閲覧（未認証）からは一律拒否することを明示的に検証
  - _要件: 1-7, 2-5, 4-1, 4-2, 4-3, 4-4, 4-12_

- [x] 17. 確定ロックのロック違反テストを作成する
  - `tests/test_lock.py`: 確定済み日付への `PUT entries`/`POST skips` が 409 になることを検証
  - _要件: 3-4, 5.4-3_

---

## フェーズ E: バッチ Lambda（確定・リマインド・通知）

- [x] 18. 確定バッチ Lambda を実装する
  - `backend/src/batch/confirm.py`: 前日算出 → 全アクティブルーム列挙（GSI2）→ 判定 → `RESULT` 保存（locked=true）→ 冪等スキップ（既確定）
  - _要件: 3-1, 3-2, 3-3, 3-5_

- [x] 19. Discord 送信（urllib）と冪等通知を実装する
  - `backend/src/batch/notify.py`: `urllib.request` 送信、タイムアウト、`discordNotifiedAt` の条件付き更新による二重送信防止、失敗時は他ルーム継続＋失敗記録
  - _要件: 4-5, 4-8, 4-9_

- [x] 20. 23:00 リマインド Lambda を実装する
  - `backend/src/batch/remind.py`: リマインド ON かつ未達成メンバーありのルームにのみ黄色 Embed を送信
  - _要件: 4-11_

- [x] 21. バッチの pytest を作成する
  - `tests/test_confirm.py`（冪等・ストリーク増減・ロック付与）, `test_notify.py`（二重送信防止・失敗時継続）
  - _要件: 3-5, 4-8, 4-9, 5.4-3_

---

## フェーズ F: SAM テンプレート・IAM・スケジューラ

- [x] 22. SAM テンプレートを作成する
  - `template.yaml`: HTTP API, Lambda（API/確定/リマインド, Python 3.12, **arm64 / メモリ128〜256MB**）, DynamoDB（PK/SK + GSI1/GSI2, **PROVISIONED 固定キャパシティ 本体5/5・GSI1 5/5・GSI2 2/2**, PITR 無効, TTL 有効）, 環境変数
  - _要件: 1.1, 4.6, 全体_

- [x] 23. EventBridge Scheduler（Asia/Tokyo）を定義する
  - `AWS::Scheduler::Schedule` × 2（`cron(0 0 * * ? *)` / `cron(0 23 * * ? *)`, TZ Asia/Tokyo, FlexibleTimeWindow OFF）
  - _要件: 3-1, 4-11_

- [x] 24. IAM 最小権限を定義する
  - API/バッチ各ロールを自テーブル・自 index・自ロググループへ限定、Scheduler ロールは対象 2 関数の InvokeFunction のみ
  - _要件: 4.1-4, 設計 7章_

- [x] 24b. コスト最適化リソース設定を組み込み検証する
  - 各 Lambda ロググループに `RetentionInDays: 14` を明示、HTTP API ステージに `ThrottlingRateLimit: 10 / ThrottlingBurstLimit: 20`、DynamoDB 合計キャパシティ 25/25 以下、Secrets Manager / KMS CMK / NAT Gateway を使用しないことを確認
  - _要件: 4.6-1〜4_

---

## フェーズ G: フロントエンド 共通コア

- [x] 25. フロント用コアロジック（JS）を実装する
  - `frontend/src/js/core/{date,validate,judge,embed}.js`: バックエンドと同一仕様を JS 実装
  - _要件: 5-1, 5-4, 2-4, 3-2, 3-3, 4-2, 4-6, 4-7, 4-10_

- [x] 26. コアロジックの node:test を作成し全通過を確認する
  - `frontend/test/{date,validate,judge,embed}.test.js`、および `frontend/test/shared_cases.test.js`（`shared/testcases/*.json` を読み込み Python と同一入力・期待値を検証）
  - _要件: 5.4-3_

---

## フェーズ H: フロントエンド Repository 層

- [x] 27. Repository インターフェースと選択ロジックを実装する
  - `Repository.js`（JSDoc 型）, `index.js`（`config.js` の MODE で Mock/Api 切替）, `config.js`/`config.sample.js`（MODE と API ベース URL の環境切替）
  - トークンストア（`roomId` ごとに LocalStorage 保存、`logout/logoutAll`、401 時の破棄・再認証誘導）
  - _要件: 5-1, 5-3, 1-8, 1-11, 4.6-5_

- [x] 28. MockRepository を実装する
  - LocalStorage ストア、擬似複数ユーザー、トークンの多端末・スライディング延長の擬似再現、`runDailyJudgeNow`（擬似確定）、Webhook テスト/確定時の Embed プレビュー生成（実送信なし）
  - _要件: 5-2, 5-4, 1-8, 1-9, 1-10, 4-13, 4-14_

- [x] 29. ApiRepository を実装する
  - `fetch` で各エンドポイント呼び出し、`baseUrl`/`memberToken` 管理、`X-Member-Token` 付与、401 ハンドリング、エラー整形
  - _要件: 5-1, 5-3, 1-11_

---

## フェーズ I: フロントエンド UI

- [x] 30. ベース HTML/CSS とモーダル/タブ基盤を実装する
  - `[hidden] { display: none !important; }`、モーダルの Esc・背景クリック close、タブ切替
  - _要件: 4.3-1, 4.3-2_

- [x] 31. ルーム作成・参加・閲覧専用モードの UI を実装する
  - 招待リンク（`?room=<token>`）処理、参加フォーム（表示名＋4桁パスコード）、閲覧者は操作 UI を無効化
  - _要件: 1-1, 1-2, 1-4_

- [x] 32. ルーム一覧比較・カウントダウン UI を実装する
  - 全メンバーの当日達成状況の横並び比較、00:00 までの秒更新カウントダウン
  - _要件: 1-3, 4.3-4_

- [x] 33. 習慣管理・記録・BeReal ぼかし・スキップ UI を実装する
  - 習慣登録/編集/アーカイブ、チェック/数値/メモ更新、必須達成までメモをぼかす、スキップ（理由入力・月2回）
  - _要件: 2-1, 2-2, 2-3, 2-5, 2-6_

- [x] 34. 結果発表ボード・履歴・分析 UI を実装する
  - 全員達成/未達成あり表示（未達成者名＋習慣名）、連帯ストリーク、90日ヒートマップ、曜日別達成率
  - _要件: 3-2, 3-3, 3-6_

- [x] 35. Discord 設定・プレビュー・デバッグ UI を実装する
  - Webhook 登録/更新/削除（末尾マスク表示）、通知/リマインド ON・OFF、テスト送信、Mock の Embed プレビュー、「00:00 を今すぐ擬似実行」ボタン
  - _要件: 4-1, 4-3, 4-4, 4-12, 4-13, 4-14_

- [x] 35b. アカウント運用 UI を実装する
  - 再認証モーダル（401時）、ログアウト／ユーザー切替、全端末ログアウト、パスコード変更、owner によるパスコードリセット
  - _要件: 1-11_

---

## フェーズ J: ドキュメント・最終確認

- [x] 36. README（日本語）を作成する
  - Discord Webhook 取得手順、`sam build && sam deploy --guided` 手順、フロント接続設定（MODE 切替・baseUrl）手順
  - _要件: 5.4-2_

- [x] 37. 全テスト通過を最終確認する
  - `pytest`（backend）と `node:test`（frontend）を実行し、判定/ロック/Embed/検証の全テスト通過を確認
  - _要件: 5.4-3_
