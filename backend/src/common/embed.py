"""Discord Embed ビルダー。

全員達成（緑）／未達成あり（赤）／リマインド（黄）／テスト の Embed を生成する。
Discord の制限（title 256 / description 4096 / field value 1024 / fields 25 /
embed 合計 6000 文字）を必ず満たすよう、切り詰めと集約を行う。
"""

from __future__ import annotations

from typing import Any

# Discord の各種上限。
LIMIT_TITLE = 256
LIMIT_DESCRIPTION = 4096
LIMIT_FIELD_NAME = 256
LIMIT_FIELD_VALUE = 1024
LIMIT_FIELDS_COUNT = 25
LIMIT_EMBED_TOTAL = 6000

# カラーコード（要件 4-6/4-7/4-11）。
COLOR_ALL_DONE = 0x22C55E  # 緑 = 2282860
COLOR_INCOMPLETE = 0xEF4444  # 赤 = 15682818
COLOR_REMINDER = 0xF59E0B  # 黄 = 16096011
COLOR_TEST = 0x3B82F6  # 青（テスト用）

# フロントのルームURL基底（通知の「ルームへのリンク」用）。環境で差し替え可能。
ROOM_URL_BASE = "https://example.com/"

# アプリ名（ブランディング統一）。Embed フッターに表記する。
APP_NAME = "habilog"


def truncate(text: str, limit: int) -> str:
    """text を limit 文字以内に収める。超過時は末尾を … に置換。"""
    if text is None:
        return ""
    if len(text) <= limit:
        return text
    if limit <= 1:
        return text[:limit]
    return text[: limit - 1] + "…"


def _room_url(room: dict) -> str:
    token = room.get("inviteToken", "")
    return f"{ROOM_URL_BASE}?room={token}"


def _footer(room: dict) -> dict:
    """Embed フッター: アプリ名（habilog）＋ルーム名を表記する。"""
    name = room.get("name", "")
    text = f"{APP_NAME} ・ {name}" if name else APP_NAME
    return {"text": text}


def goal_progress(streak, goal_days):
    """目標進捗を算出する。goal_days が None（無期限）なら None を返す。

    返り値: {"goalDays", "streak", "remaining", "reached"}
    - remaining: 目標までの残り日数（0 以上）
    - reached:   streak が目標日数以上か
    """
    if goal_days is None:
        return None
    streak = int(streak or 0)
    goal = int(goal_days)
    remaining = max(0, goal - streak)
    return {
        "goalDays": goal,
        "streak": streak,
        "remaining": remaining,
        "reached": streak >= goal,
    }


def _goal_line(room: dict, streak) -> str:
    """目標進捗を表す説明文の 1 行を返す（無期限なら空文字）。"""
    prog = goal_progress(streak, room.get("goalDays"))
    if not prog:
        return ""
    if prog["reached"]:
        return f"🎯 目標 **{prog['goalDays']}日** 達成中（{prog['streak']} / {prog['goalDays']}日）"
    return f"🎯 目標進捗 **{prog['streak']} / {prog['goalDays']}日**（あと{prog['remaining']}日）"


def _embed_text_length(embed: dict) -> int:
    """embed 内の全テキスト長の合計（Discord の 6000 文字制限の計算対象）。"""
    total = len(embed.get("title", "")) + len(embed.get("description", ""))
    footer = embed.get("footer") or {}
    total += len(footer.get("text", ""))
    author = embed.get("author") or {}
    total += len(author.get("name", ""))
    for field in embed.get("fields", []):
        total += len(field.get("name", "")) + len(field.get("value", ""))
    return total


def _enforce_limits(embed: dict) -> dict:
    """embed 全体が Discord 制限を満たすよう最終調整する。

    - title / description / 各 field を個別上限に切り詰め。
    - fields は 25 個以内に丸め、超過分は末尾フィールドで件数を集約表示。
    - embed 合計 6000 文字を超える場合は description → fields の順に削る。
    """
    embed["title"] = truncate(embed.get("title", ""), LIMIT_TITLE)
    embed["description"] = truncate(embed.get("description", ""), LIMIT_DESCRIPTION)

    fields = embed.get("fields", [])
    for field in fields:
        field["name"] = truncate(field.get("name", ""), LIMIT_FIELD_NAME)
        field["value"] = truncate(field.get("value", ""), LIMIT_FIELD_VALUE)

    # フィールド数の上限（超過分は 1 枠に集約）。
    if len(fields) > LIMIT_FIELDS_COUNT:
        kept = fields[: LIMIT_FIELDS_COUNT - 1]
        omitted = len(fields) - len(kept)
        kept.append(
            {
                "name": "ほか",
                "value": truncate(f"…他 {omitted} 件", LIMIT_FIELD_VALUE),
                "inline": False,
            }
        )
        fields = kept
    embed["fields"] = fields

    # 合計文字数の上限順守（超過時は後ろから削る）。
    while _embed_text_length(embed) > LIMIT_EMBED_TOTAL and embed["fields"]:
        embed["fields"].pop()
    if _embed_text_length(embed) > LIMIT_EMBED_TOTAL:
        overflow = _embed_text_length(embed) - LIMIT_EMBED_TOTAL
        desc = embed.get("description", "")
        embed["description"] = truncate(desc, max(0, len(desc) - overflow))
    return embed


def _summarize_members_field(name: str, members: list[str]) -> dict:
    """メンバー名の配列を 1 フィールドにまとめる（fields 数の節約）。"""
    if not members:
        value = "（なし）"
    else:
        value = "\n".join(f"・{m}" for m in members)
    return {"name": name, "value": truncate(value, LIMIT_FIELD_VALUE), "inline": False}


def build_all_done_embed(room: dict, result: dict) -> dict:
    """全員達成の Embed（緑）。"""
    date = result.get("date", "")
    streak = result.get("streakAfter", room.get("solidarityStreak", 0))

    fields: list[dict] = []
    fields.append(_summarize_members_field("✅ 達成メンバー", result.get("doneMembers", [])))

    skipped = result.get("skippedMembers", [])
    if skipped:
        lines = [f"・{s['displayName']}（{s.get('reason', '')}）" for s in skipped]
        fields.append(
            {
                "name": "😴 公認スキップ",
                "value": truncate("\n".join(lines), LIMIT_FIELD_VALUE),
                "inline": False,
            }
        )

    lines = [f"グループ連帯ストリーク **{streak}日** 継続中 🔥"]
    goal_line = _goal_line(room, streak)
    if goal_line:
        lines.append(goal_line)
        prog = goal_progress(streak, room.get("goalDays"))
        # ちょうど目標日数を達成した日は祝福の文言を添える。
        if prog and prog["streak"] == prog["goalDays"]:
            lines.append(f"🎉 {prog['goalDays']}日目標を達成しました！おめでとう！")
    lines.append(f"[ルームを開く]({_room_url(room)})")

    embed = {
        "title": f"✅ 全員達成！（{date}）",
        "description": "\n".join(lines),
        "color": COLOR_ALL_DONE,
        "fields": fields,
        "footer": _footer(room),
    }
    return _enforce_limits(embed)


def build_incomplete_embed(room: dict, result: dict) -> dict:
    """未達成ありの Embed（赤）。未達成メンバー名と未達成だった習慣を明記。"""
    date = result.get("date", "")
    incomplete = result.get("incompleteMembers", [])

    fields: list[dict] = []
    for member in incomplete:
        habits = "、".join(member.get("missingHabits", []))
        fields.append(
            {
                "name": f"❌ {member.get('displayName', '')}",
                "value": truncate(f"未達成: {habits}", LIMIT_FIELD_VALUE),
                "inline": False,
            }
        )
    fields.append(_summarize_members_field("✅ 達成メンバー", result.get("doneMembers", [])))

    embed = {
        "title": f"⚠️ 未達成あり（{date}）",
        "description": "連帯ストリークは **0 にリセット** されました。\n"
        f"[ルームを開く]({_room_url(room)})",
        "color": COLOR_INCOMPLETE,
        "fields": fields,
        "footer": _footer(room),
    }
    return _enforce_limits(embed)


def build_reminder_embed(room: dict, date: str, incomplete_members: list[dict]) -> dict:
    """23:00 リマインドの Embed（黄）。未達成メンバー名を明記。"""
    names = [m.get("displayName", "") for m in incomplete_members]
    lines = ["00:00（JST）の締め切りまであと1時間です。"]
    # リマインド時点の現ストリークに対する目標進捗を添える。
    goal_line = _goal_line(room, room.get("solidarityStreak", 0))
    if goal_line:
        lines.append(goal_line)
    lines.append(f"[ルームを開く]({_room_url(room)})")
    embed = {
        "title": f"⏰ 残り1時間！（{date}）",
        "description": "\n".join(lines),
        "color": COLOR_REMINDER,
        "fields": [_summarize_members_field("まだ未達成のメンバー", names)],
        "footer": _footer(room),
    }
    return _enforce_limits(embed)


def build_poke_embed(room: dict, from_name: str, target_name: str, date: str,
                     remaining_seconds: int, missing_count: int) -> dict:
    """「つつく」の軽い催促 Embed（黄）。送信者→相手、残り時間と未達習慣数を示す。"""
    hours = max(0, remaining_seconds) // 3600
    minutes = (max(0, remaining_seconds) % 3600) // 60
    embed = {
        "title": f"👀 つつかれました！（{date}）",
        "description": (
            f"**{from_name}** さんが **{target_name}** さんをつつきました！\n"
            f"締め切りまで約 {hours}時間{minutes}分 / 未達の必須習慣 {missing_count}件\n"
            f"[ルームを開く]({_room_url(room)})"
        ),
        "color": COLOR_REMINDER,
        "footer": _footer(room),
    }
    return _enforce_limits(embed)


def build_test_embed(room: dict) -> dict:
    """テスト通知の Embed（青）。"""
    embed = {
        "title": "🔔 テスト通知",
        "description": f"「{room.get('name', '')}」の Discord 連携は正常です。\n"
        f"[ルームを開く]({_room_url(room)})",
        "color": COLOR_TEST,
        "footer": _footer(room),
    }
    return _enforce_limits(embed)


def build_payload(embed: dict) -> dict[str, Any]:
    """Discord Webhook へ送る最終ペイロード（embeds のみ）。"""
    return {"embeds": [embed]}
