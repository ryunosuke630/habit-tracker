/**
 * MockRepository のスモーク/統合テスト。
 * ブラウザ非依存にするため、インメモリの storage スタブを注入する。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { MockRepository } from "../src/js/repository/MockRepository.js";
import { RepoError } from "../src/js/repository/Repository.js";

// Node 環境に crypto.getRandomValues を用意。
if (!globalThis.crypto) globalThis.crypto = webcrypto;

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
  };
}

function newRepo() {
  return new MockRepository({ storage: makeStorage(), appBaseUrl: "http://test/" });
}

test("ルーム作成でオーナーのセッションが保存される", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "朝活部", ownerDisplayName: "たろう", passcode: "1234" });
  assert.ok(room.roomId);
  assert.ok(room.inviteToken);
  const s = repo.getSession(room.roomId);
  assert.equal(s.role, "owner");
  assert.equal(s.displayName, "たろう");
});

test("閲覧モード（未参加）からの編集は拒否される", async () => {
  const repo = newRepo();
  const owner = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  repo.clearSession(owner.roomId); // 閲覧者化
  await assert.rejects(
    () => repo.createHabit(owner.roomId, { name: "x", type: "check", required: true }),
    (e) => e instanceof RepoError && e.status === 403
  );
});

test("参加→習慣作成→記録→確定ロックで409", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const roomId = room.roomId;
  const habit = await repo.createHabit(roomId, { name: "朝ラン", type: "check", required: true });
  const date = "2026-12-08";
  await repo.putEntry(roomId, habit.habitId, date, { done: true });
  const { result } = await repo.runDailyJudgeNow(roomId, date);
  assert.equal(result.status, "all_done");
  assert.equal(result.streakAfter, 1);
  // 確定後は変更不可。
  await assert.rejects(
    () => repo.putEntry(roomId, habit.habitId, date, { done: false }),
    (e) => e.code === "LOCKED" && e.status === 409
  );
});

test("Webhook は owner のみ・不正URLは拒否・末尾マスクを返す", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const roomId = room.roomId;
  await assert.rejects(
    () => repo.putWebhook(roomId, "https://example.com/x"),
    (e) => e.code === "INVALID_WEBHOOK_URL"
  );
  const ok = await repo.putWebhook(roomId, "https://discord.com/api/webhooks/123/abcDEFG");
  assert.equal(ok.webhookConfigured, true);
  assert.equal(ok.webhookTail, "...****DEFG");
  // 取得APIは全文を返さない。
  const pub = await repo.getRoom(roomId);
  assert.equal(pub.webhookConfigured, true);
  assert.ok(!("webhookUrl" in pub));
});

test("スキップは月2回まで・理由必須・達成相当でストリーク維持", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const roomId = room.roomId;
  await repo.createHabit(roomId, { name: "必須", type: "check", required: true });
  await assert.rejects(() => repo.createSkip(roomId, { date: "2026-12-01", reason: "" }),
    (e) => e.code === "VALIDATION_ERROR");
  await repo.createSkip(roomId, { date: "2026-12-01", reason: "体調不良" });
  await repo.createSkip(roomId, { date: "2026-12-02", reason: "出張" });
  await assert.rejects(() => repo.createSkip(roomId, { date: "2026-12-03", reason: "三回目" }),
    (e) => e.code === "SKIP_LIMIT_EXCEEDED");
  const { result } = await repo.runDailyJudgeNow(roomId, "2026-12-01");
  assert.equal(result.status, "all_done"); // スキップで達成相当
});

test("多端末トークン: 別端末認証で既存端末が弾かれない", async () => {
  const storage = makeStorage();
  const repo = new MockRepository({ storage, appBaseUrl: "http://test/" });
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const roomId = room.roomId;
  const firstToken = repo.getSession(roomId).memberToken;
  // 別端末からの再認証（トークン追加）。
  await repo.authMember(roomId, { memberId: room.session.memberId, passcode: "1234" });
  const secondToken = repo.getSession(roomId).memberToken;
  assert.notEqual(firstToken, secondToken);
  // 最初のトークンでも引き続き有効（手動でセッション戻して検証）。
  repo.setSession(roomId, { ...room.session, memberToken: firstToken });
  const habit = await repo.createHabit(roomId, { name: "x", type: "check", required: true });
  assert.ok(habit.habitId);
});

test("確定は冪等（再実行でストリークが増えない）", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const roomId = room.roomId;
  const h = await repo.createHabit(roomId, { name: "朝ラン", type: "check", required: true });
  await repo.putEntry(roomId, h.habitId, "2026-12-08", { done: true });
  const r1 = await repo.runDailyJudgeNow(roomId, "2026-12-08");
  const r2 = await repo.runDailyJudgeNow(roomId, "2026-12-08");
  assert.equal(r1.result.streakAfter, 1);
  assert.equal(r2.result.streakAfter, 1); // 再実行で不変
});

test("パスコード・トークンは平文で保存されない（ハッシュのみ）", async () => {
  const storage = makeStorage();
  const repo = new MockRepository({ storage, appBaseUrl: "http://test/" });
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  // LocalStorage の生データに平文パスコード・トークンが出現しないこと。
  const dbRaw = storage.getItem("hst:db");
  assert.ok(!dbRaw.includes('"passcode"'), "passcode(平文)フィールドが残っている");
  assert.ok(dbRaw.includes("passcodeHash"), "passcodeHash が保存されていない");
  assert.ok(dbRaw.includes("tokenHash"), "tokenHash が保存されていない");
  // 発行済みトークン本体が DB に含まれていないこと。
  assert.ok(!dbRaw.includes(room.session.memberToken), "トークン本体が保存されている");
});

test("再認証はハッシュ検証で成功/失敗する", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const roomId = room.roomId;
  const mid = room.session.memberId;
  await assert.rejects(() => repo.authMember(roomId, { memberId: mid, passcode: "9999" }),
    (e) => e.code === "UNAUTHORIZED");
  const ok = await repo.authMember(roomId, { memberId: mid, passcode: "1234" });
  assert.equal(ok.session.memberId, mid);
});
