/**
 * 習慣の実施曜日（daysOfWeek）のバリデーション・判定・MockRepository フロー。
 * バックエンドの test_days_of_week.py と同一方針。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  validateDaysOfWeek,
  normalizeDaysOfWeek,
  dayIndexOf,
  habitAppliesOn,
} from "../src/js/core/validate.js";
import { judgeRoom } from "../src/js/core/judge.js";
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
test("daysOfWeek 正常系", () => {
  assert.ok(validateDaysOfWeek(null));
  assert.ok(validateDaysOfWeek([0]));
  assert.ok(validateDaysOfWeek([1, 2, 3, 4, 5]));
  assert.ok(validateDaysOfWeek([0, 6]));
  assert.ok(validateDaysOfWeek([6, 5, 4, 3, 2, 1, 0]));
});

test("daysOfWeek 異常系", () => {
  assert.ok(!validateDaysOfWeek([]));
  assert.ok(!validateDaysOfWeek([7]));
  assert.ok(!validateDaysOfWeek([-1]));
  assert.ok(!validateDaysOfWeek([1, 1]));
  assert.ok(!validateDaysOfWeek([1.5]));
  assert.ok(!validateDaysOfWeek(["1"]));
  assert.ok(!validateDaysOfWeek([true]));
  assert.ok(!validateDaysOfWeek(3));
});

test("normalizeDaysOfWeek は昇順", () => {
  assert.deepEqual(normalizeDaysOfWeek([5, 1, 3]), [1, 3, 5]);
  assert.equal(normalizeDaysOfWeek(null), null);
});

test("dayIndexOf（0=日..6=土）", () => {
  assert.equal(dayIndexOf("2026-12-06"), 0); // 日
  assert.equal(dayIndexOf("2026-12-08"), 2); // 火
  assert.equal(dayIndexOf("2026-12-12"), 6); // 土
});

test("habitAppliesOn", () => {
  const weekday = { daysOfWeek: [1, 2, 3, 4, 5] };
  assert.ok(habitAppliesOn(weekday, "2026-12-08"));
  assert.ok(!habitAppliesOn(weekday, "2026-12-06"));
  assert.ok(habitAppliesOn({ daysOfWeek: null }, "2026-12-06"));
  assert.ok(habitAppliesOn({}, "2026-12-06"));
});

// ---------- 判定（Python と一致）----------
test("judgeRoom: 休みの日は除外して達成扱い", () => {
  const out = judgeRoom({
    streakBefore: 0, date: "2026-12-06",
    members: [{
      memberId: "m1", displayName: "た", skipped: false,
      habits: [{ name: "平日ラン", type: "check", required: true, archived: false, daysOfWeek: [1, 2, 3, 4, 5], done: false }],
    }],
  });
  assert.equal(out.status, "all_done");
  assert.deepEqual(out.doneMembers, ["た"]);
});

// ---------- MockRepository ----------
test("createHabit は daysOfWeek を正規化保存／不正は拒否", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const rid = room.roomId;
  const h = await repo.createHabit(rid, { name: "平日ラン", type: "check", daysOfWeek: [5, 1, 3] });
  assert.deepEqual(h.daysOfWeek, [1, 3, 5]);
  await assert.rejects(
    () => repo.createHabit(rid, { name: "x", type: "check", daysOfWeek: [7] }),
    (e) => e instanceof RepoError && e.status === 400
  );
  await assert.rejects(
    () => repo.createHabit(rid, { name: "x", type: "check", daysOfWeek: [] }),
    (e) => e.status === 400
  );
});

test("runDailyJudgeNow は休みの必須習慣を未達にしない", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const rid = room.roomId;
  // 日曜のみの必須習慣。火曜(2026-12-08)は休み→未達にならない。
  await repo.createHabit(rid, { name: "日曜掃除", type: "check", required: true, daysOfWeek: [0] });
  const { result } = await repo.runDailyJudgeNow(rid, "2026-12-08");
  assert.equal(result.status, "all_done");
});
