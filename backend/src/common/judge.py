"""00:00（JST）確定の判定ロジック。

要件・設計（design.md 4章）に従い、ルーム内の全メンバーが必須習慣を
達成（またはスキップ）していれば「全員達成（all_done）」、1人でも未達成なら
「未達成あり（has_incomplete）」とし、グループ連帯ストリークを増減する。

この関数は DynamoDB など I/O に依存しない純粋ロジックとして実装し、
``shared/testcases/judge_cases.json`` と同一仕様で pytest / node:test から検証する。
"""

from __future__ import annotations

from typing import Any

from .validate import habit_applies_on


def _member_required_habits(member: dict, date: str | None) -> list[dict]:
    """メンバーの「アーカイブ外・必須・その日が対象曜日」の習慣を返す。

    date が None の場合は曜日フィルタを行わない（後方互換）。
    対象外（休み）の習慣は判定・未達対象から除外される。
    """
    result = []
    for h in member.get("habits", []):
        if not h.get("required") or h.get("archived"):
            continue
        if date is not None and not habit_applies_on(h, date):
            continue  # その日は対象外（休み）
        result.append(h)
    return result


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


def _missing_required_habits(member: dict, date: str | None) -> list[str]:
    """未達成だった必須習慣の名前リストを返す（達成していれば空）。"""
    missing = []
    for habit in _member_required_habits(member, date):
        if not _is_habit_done(habit):
            missing.append(habit.get("name", ""))
    return missing


def judge_room(room_input: dict[str, Any]) -> dict[str, Any]:
    """ルームの当日判定を行い DailyResult 相当の辞書を返す。

    入力は ``{"streakBefore": int, "date": "YYYY-MM-DD"(任意), "members": [...]}``。
    出力は ``status / streakAfter / doneMembers / skippedMembers / incompleteMembers``。
    date を与えると、各習慣の daysOfWeek に従い対象外（休み）の習慣を判定から除外する。
    """
    streak_before = int(room_input.get("streakBefore", 0))
    date = room_input.get("date")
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

        missing = _missing_required_habits(member, date)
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
