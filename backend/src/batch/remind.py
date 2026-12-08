"""23:00（JST）追い込みリマインド Lambda。

EventBridge Scheduler（TZ Asia/Tokyo, cron(0 23 * * ? *)）から毎日起動され、
当日分（JST基準・まだ締め切り前）について、リマインド設定がオンかつ現時点で
未達成メンバーがいるルームにのみ、黄色の Embed を送信する。
"""

from __future__ import annotations

from common import db
from common.dates import jst_date_str
from common.embed import build_payload, build_reminder_embed
from common.judge import judge_room
from common.service import public_room
from .confirm import _build_judge_input
from .notify import DiscordSendError, send_discord


def remind_room(meta: dict, date: str) -> str:
    """1 ルームのリマインド処理。処理結果の文字列を返す（ログ用）。"""
    room_id = meta["roomId"]
    if not meta.get("remindEnabled") or not meta.get("notifyEnabled") or not meta.get("webhookUrl"):
        return "skipped(settings)"

    judged = judge_room(_build_judge_input(room_id, date, int(meta.get("solidarityStreak", 0))))
    incomplete = judged["incompleteMembers"]
    if not incomplete:
        return "skipped(all_done)"  # 未達成がいなければ送らない

    room_pub = public_room(meta, db.query_prefix(room_id, "MEMBER#"))
    payload = build_payload(build_reminder_embed(room_pub, date, incomplete))
    try:
        send_discord(meta["webhookUrl"], payload)
        return "sent"
    except DiscordSendError as e:
        return f"failed({e.reason})"


def lambda_handler(event=None, context=None):
    date = jst_date_str()  # 当日（締め切り前）
    rooms = db.list_active_rooms()
    summary = {"date": date, "sent": 0, "skipped": 0, "failed": 0}

    for meta in rooms:
        room_id = meta.get("roomId", "?")
        try:
            outcome = remind_room(meta, date)
            if outcome == "sent":
                summary["sent"] += 1
            elif outcome.startswith("failed"):
                summary["failed"] += 1
            else:
                summary["skipped"] += 1
        except Exception as e:
            summary["failed"] += 1
            print(f"[ERROR] remind failed room={room_id}: {type(e).__name__}: {e}")

    print(f"[INFO] remind summary: {summary}")
    return summary
