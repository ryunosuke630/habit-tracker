/**
 * 目標継続日数（goalDays）のバリデーション・進捗・MockRepository フロー。
 * バックエンドの test_goal_days.py と同一方針。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { validateGoalDays, normalizeGoalDays } from "../src/js/core/validate.js";
import { goalProgress } from "../src/js/core/embed.js";
import { MockRepository } from "../src/js/repository/MockRepository.js";
import { RepoError } from "../src/js/repository/Repository.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  };
}
const newRepo = () => new MockRepository({ storage: makeStorage(), appBaseUrl: "http://test/" });

// ---------- バリデーション ----------
test("goalDays の正常系", () => {
  assert.ok(validateGoalDays(null));
  assert.ok(validateGoalDays(1));
  assert.ok(validateGoalDays(30));
  assert.ok(validateGoalDays(365));
});

test("goalDays の異常系", () => {
  assert.ok(!validateGoalDays(0));
  assert.ok(!validateGoalDays(-5));
  assert.ok(!validateGoalDays(366));
  assert.ok(!validateGoalDays(14.5));
  assert.ok(!validateGoalDays("30"));
  assert.ok(!validateGoalDays(true));
});

test("normalizeGoalDays", () => {
  assert.equal(normalizeGoalDays(null), null);
  assert.equal(normalizeGoalDays(30), 30);
});

// ---------- 進捗計算（Python と一致）----------
test("goalProgress", () => {
  assert.equal(goalProgress(5, null), null);
  assert.deepEqual(goalProgress(5, 30), { goalDays: 30, streak: 5, remaining: 25, reached: false });
  const p = goalProgress(30, 30);
  assert.ok(p.reached && p.remaining === 0);
  const p2 = goalProgress(40, 30);
  assert.ok(p2.reached && p2.remaining === 0);
});

// ---------- MockRepository ----------
test("作成時 goalDays が公開情報に反映される", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({
    roomName: "部", ownerDisplayName: "o", passcode: "1234", goalDays: 30,
  });
  assert.equal(room.goalDays, 30);
  assert.equal(room.settings.goalDays, 30);
});

test("無期限（null）で作成できる", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({
    roomName: "部", ownerDisplayName: "o", passcode: "1234", goalDays: null,
  });
  assert.equal(room.goalDays, null);
});

test("作成時の不正 goalDays は拒否", async () => {
  const repo = newRepo();
  await assert.rejects(
    () => repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234", goalDays: 0 }),
    (e) => e instanceof RepoError && e.status === 400
  );
  await assert.rejects(
    () => repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234", goalDays: 400 }),
    (e) => e.status === 400
  );
});

test("オーナーは goalDays を変更できる／不正は拒否", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234", goalDays: 14 });
  const rid = room.roomId;
  const updated = await repo.updateSettings(rid, { goalDays: 30 });
  assert.equal(updated.goalDays, 30);
  const inf = await repo.updateSettings(rid, { goalDays: null });
  assert.equal(inf.goalDays, null);
  await assert.rejects(() => repo.updateSettings(rid, { goalDays: -1 }), (e) => e.status === 400);
});

test("閲覧者は goalDays を変更できない", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  repo.clearSession(room.roomId);
  await assert.rejects(
    () => repo.updateSettings(room.roomId, { goalDays: 30 }),
    (e) => e instanceof RepoError && e.status === 403
  );
});
