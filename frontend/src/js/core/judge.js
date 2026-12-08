/**
 * 00:00（JST）確定の判定ロジック。
 * バックエンドの common/judge.py と同一仕様。純粋関数。
 */

function requiredHabits(member) {
  return (member.habits || []).filter((h) => h.required && !h.archived);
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

function missingRequiredHabits(member) {
  return requiredHabits(member)
    .filter((h) => !isHabitDone(h))
    .map((h) => h.name || "");
}

/**
 * ルームの当日判定を行い DailyResult 相当のオブジェクトを返す。
 * @param {{streakBefore:number, members:Array}} roomInput
 */
export function judgeRoom(roomInput) {
  const streakBefore = Number(roomInput.streakBefore || 0);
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

    const missing = missingRequiredHabits(member);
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
