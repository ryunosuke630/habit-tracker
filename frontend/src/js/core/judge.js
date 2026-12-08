/**
 * 00:00（JST）確定の判定ロジック。
 * バックエンドの common/judge.py と同一仕様。純粋関数。
 */

import { habitAppliesOn } from "./validate.js";

/** アーカイブ外・必須・（date 指定時は）その日が対象曜日の習慣を返す。 */
function requiredHabits(member, date) {
  return (member.habits || []).filter((h) => {
    if (!h.required || h.archived) return false;
    if (date != null && !habitAppliesOn(h, date)) return false; // 対象外（休み）は除外
    return true;
  });
}

function isHabitDone(habit) {
  if (habit.type === "number") {
    const value = Number(habit.value ?? 0);
    const target = Number(habit.target ?? 0);
    if (!Number.isFinite(value) || !Number.isFinite(target)) return false;
    return value >= target;
  }
  return Boolean(habit.done);
}

function missingRequiredHabits(member, date) {
  return requiredHabits(member, date)
    .filter((h) => !isHabitDone(h))
    .map((h) => h.name || "");
}

/**
 * ルームの当日判定を行い DailyResult 相当のオブジェクトを返す。
 * @param {{streakBefore:number, date?:string, members:Array}} roomInput
 *   date（YYYY-MM-DD）を与えると daysOfWeek に従い対象外の習慣を判定から除外する。
 */
export function judgeRoom(roomInput) {
  const streakBefore = Number(roomInput.streakBefore || 0);
  const date = roomInput.date ?? null;
  const members = roomInput.members || [];

  const doneMembers = [];
  const skippedMembers = [];
  const incompleteMembers = [];

  for (const member of members) {
    const name = member.displayName || "";

    if (member.skipped) {
      skippedMembers.push({ displayName: name, reason: member.skipReason || "" });
      continue;
    }

    const missing = missingRequiredHabits(member, date);
    if (missing.length > 0) {
      incompleteMembers.push({ displayName: name, missingHabits: missing });
    } else {
      doneMembers.push(name);
    }
  }

  const status = incompleteMembers.length > 0 ? "has_incomplete" : "all_done";
  const streakAfter = status === "all_done" ? streakBefore + 1 : 0;

  return { status, streakAfter, doneMembers, skippedMembers, incompleteMembers };
}
