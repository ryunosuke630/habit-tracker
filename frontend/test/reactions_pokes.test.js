/**
 * リアクション / つつく の MockRepository テスト。
 * バックエンドの test_reactions_pokes.py と同一方針。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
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
const DATE = "2026-12-08";

/** オーナー＋未達の別メンバーを用意する。 */
async function setup() {
  const storage = makeStorage();
  const repo = new MockRepository({ storage, appBaseUrl: "http://test/" });
  const owner = await repo.createRoom({ roomName: "部", ownerDisplayName: "オーナー", passcode: "1234" });
  const rid = owner.roomId;
  const ownerId = owner.session.memberId;
  const member = await repo.joinRoom(rid, { displayName: "はなこ", passcode: "5678" });
  const mid = member.session.memberId;
  // はなこの必須習慣（未達）。joinRoom で session は member に切り替わっている。
  await repo.createHabit(rid, { name: "朝ラン", type: "check", required: true });
  return { repo, rid, owner, ownerId, mid, storage };
}

/** セッションを指定メンバーに戻す（Mock の擬似ユーザー切替）。 */
function useMember(repo, rid, session) {
  repo.setSession(rid, session);
}

// ---------- リアクション ----------
test("リアクションのトグル（押す→取り消す）と自分ハイライト集計", async () => {
  const { repo, rid, owner, ownerId, mid } = await setup();
  useMember(repo, rid, owner.session); // オーナーとして操作
  const r1 = await repo.toggleReaction(rid, DATE, { targetMemberId: mid, emoji: "🔥" });
  assert.equal(r1.active, true);
  assert.deepEqual(r1.reactions[mid]["🔥"], [ownerId]);
  const r2 = await repo.toggleReaction(rid, DATE, { targetMemberId: mid, emoji: "🔥" });
  assert.equal(r2.active, false);
  assert.deepEqual(r2.reactions[mid] && r2.reactions[mid]["🔥"], undefined);
});

test("不正絵文字は拒否", async () => {
  const { repo, rid, owner, mid } = await setup();
  useMember(repo, rid, owner.session);
  await assert.rejects(
    () => repo.toggleReaction(rid, DATE, { targetMemberId: mid, emoji: "😈" }),
    (e) => e instanceof RepoError && e.status === 400
  );
});

test("閲覧モードはリアクション不可", async () => {
  const { repo, rid, mid } = await setup();
  repo.clearSession(rid);
  await assert.rejects(
    () => repo.toggleReaction(rid, DATE, { targetMemberId: mid, emoji: "🔥" }),
    (e) => e.status === 403
  );
});

test("確定ロック後もリアクションは可能", async () => {
  const { repo, rid, owner, mid, storage } = await setup();
  useMember(repo, rid, owner.session);
  // Mock の内部 DB を直接いじってロック状態を作る。
  const db = JSON.parse(storage.getItem("hst:db"));
  db.rooms[rid].results[DATE] = { date: DATE, status: "has_incomplete", locked: true };
  storage.setItem("hst:db", JSON.stringify(db));
  const r = await repo.toggleReaction(rid, DATE, { targetMemberId: mid, emoji: "👏" });
  assert.equal(r.active, true);
});

// ---------- つつく ----------
async function withWebhook(repo, rid, owner) {
  useMember(repo, rid, owner.session);
  await repo.putWebhook(rid, "https://discord.com/api/webhooks/123/abc");
}

test("つつく: プレビュー返却＆1日1回制限", async () => {
  const { repo, rid, owner, mid } = await setup();
  await withWebhook(repo, rid, owner);
  const res = await repo.pokeMember(rid, { targetMemberId: mid, date: DATE });
  assert.equal(res.poked, true);
  assert.equal(res.sent, false); // Mock は実送信しない
  assert.ok(res.preview.embeds[0].title.includes("つつかれました"));
  // 2回目は 429。
  await assert.rejects(
    () => repo.pokeMember(rid, { targetMemberId: mid, date: DATE }),
    (e) => e.status === 429
  );
});

test("つつく: 自分自身・達成済み・Webhook未設定・閲覧を拒否", async () => {
  const { repo, rid, owner, ownerId, mid } = await setup();
  // Webhook 未設定の状態でまず拒否を確認。
  useMember(repo, rid, owner.session);
  await assert.rejects(
    () => repo.pokeMember(rid, { targetMemberId: mid, date: DATE }),
    (e) => e.code === "WEBHOOK_NOT_CONFIGURED"
  );
  await repo.putWebhook(rid, "https://discord.com/api/webhooks/123/abc");
  // 自分自身。
  await assert.rejects(
    () => repo.pokeMember(rid, { targetMemberId: ownerId, date: DATE }),
    (e) => e.status === 400
  );
  // 閲覧モード。
  repo.clearSession(rid);
  await assert.rejects(
    () => repo.pokeMember(rid, { targetMemberId: mid, date: DATE }),
    (e) => e.status === 403
  );
});

test("つつく: 達成済みメンバーは拒否、listPokes で済みが分かる", async () => {
  const { repo, rid, owner, mid } = await setup();
  await withWebhook(repo, rid, owner);
  // はなこの習慣を達成させる（はなことして記録）。
  // owner セッション中なので、はなこの習慣は owner からは記録できない→擬似的に entries を入れる。
  // ここでは「達成済み拒否」を確認するため、はなこで再認証して記録する。
  const re = await repo.authMember(rid, { memberId: mid, passcode: "5678" });
  const habits = await repo.listHabits(rid);
  const h = habits.find((x) => x.memberId === mid);
  await repo.putEntry(rid, h.habitId, DATE, { done: true });
  // オーナーに戻してつつく→達成済みで拒否。
  useMember(repo, rid, owner.session);
  await assert.rejects(
    () => repo.pokeMember(rid, { targetMemberId: mid, date: DATE }),
    (e) => e.code === "ALREADY_DONE"
  );
});
