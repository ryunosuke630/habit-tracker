"""00:00（JST）確定の判定ロジック。

要件・設計（design.md 4章）に従い、ルーム内の全メンバーが必須習慣を
達成（またはスキップ）していれば「全員達成（all_done）」、1人でも未達成なら
「未達成あり（has_incomplete）」とし、グループ連帯ストリークを増減する。

この関数は DynamoDB など I/O に依存しない純粋ロジックとして実装し、
``shared/testcases/judge_cases.json`` と同一仕様で pytest / node:test から検証する。
"""

from __future__ import annotations

from typing import Any


def _member_required_habits(member: dict) -> list[dict]:
    """メンバーの「アーカイブされていない必須習慣」を返す。"""
    return [
        h
        for h in member.get("habits", [])
        if h.get("required") and not h.get("archived")
    ]


def _is_habit_done(habit: dict) -> bool:
    """単一習慣の達成判定。check は done==True、number は value>=target。"""
    if habit.get("type") == "number":
        try:
            value = float(habit.get("value", 0))
            target = float(habit.get("target", 0))
        except (TypeError, ValueError):
            return False
        return value >= target
    # チェック型。
    return bool(habit.get("done"))


def _missing_required_habits(member: dict) -> list[str]:
    """未達成だった必須習慣の名前リストを返す（達成していれば空）。"""
    missing = []
    for habit in _member_required_habits(member):
        if not _is_habit_done(habit):
            missing.append(habit.get("name", ""))
    return missing


def judge_room(room_input: dict[str, Any]) -> dict[str, Any]:
    """ルームの当日判定を行い DailyResult 相当の辞書を返す。

    入力は ``{"streakBefore": int, "members": [...]}``。
    出力は ``status / streakAfter / doneMembers / skippedMembers / incompleteMembers``。
    """
    streak_before = int(room_input.get("streakBefore", 0))
    members = room_input.get("members", [])

    done_members: list[str] = []
    skipped_members: list[dict] = []
    incomplete_members: list[dict] = []

    for member in members:
        name = member.get("displayName", "")

        # スキップ成立者は達成相当（未達成者に含めない）。
        if member.get("skipped"):
            skipped_members.append(
                {"displayName": name, "reason": member.get("skipReason", "")}
            )
            continue

        missing = _missing_required_habits(member)
        if missing:
            incomplete_members.append(
                {"displayName": name, "missingHabits": missing}
            )
        else:
            # 必須0件のメンバーもここに入る（達成扱い）。
            done_members.append(name)

    if incomplete_members:
        status = "has_incomplete"
        streak_after = 0
    else:
        status = "all_done"
        streak_after = streak_before + 1

    return {
        "status": status,
        "streakAfter": streak_after,
        "doneMembers": done_members,
        "skippedMembers": skipped_members,
        "incompleteMembers": incomplete_members,
    }
