"""00:00（JST）確定バッチ Lambda。

EventBridge Scheduler（TZ Asia/Tokyo, cron(0 0 * * ? *)）から毎日起動され、
前日分（JST基準）の DailyResult を全アクティブルームについて算出・保存し、
通知設定がオンのルームへ Discord Embed を送信する。

冪等性: 既に確定済み（RESULT の locked=true）の日付は再計算・再送信しない。
耐障害性: 1ルームの失敗は他ルームへ波及させない。
"""

from __future__ import annotations

from common import db
from common.dates import iso_utc, target_date_from_jst_midnight
from common.embed import build_all_done_embed, build_incomplete_embed, build_payload
from common.judge import judge_room
from common.service import public_room
from .notify import DiscordSendError, send_discord


def _build_judge_input(room_id: str, date: str, streak_before: int) -> dict:
    members = db.query_prefix(room_id, "MEMBER#")
    habits = db.query_prefix(room_id, "HABIT#")
    entries = db.query_prefix(room_id, f"ENTRY#{date}#")
    skips = db.query_prefix(room_id, f"SKIP#{date}#")
    entry_map = {f"{e['memberId']}:{e['habitId']}": e for e in entries}
    skip_map = {s["memberId"]: s for s in skips}

    member_inputs = []
    for m in members:
        mid = m["memberId"]
        mh = []
        for h in habits:
            if h["memberId"] != mid:
                continue
            e = entry_map.get(f"{mid}:{h['habitId']}", {})
            mh.append(
                {
                    "habitId": h["habitId"], "name": h["name"], "type": h["type"],
                    "required": bool(h["required"]), "archived": bool(h.get("archived")),
                    "target": h.get("target"), "done": e.get("done"), "value": e.get("value"),
                    "daysOfWeek": h.get("daysOfWeek"),
                }
            )
        skip = skip_map.get(mid)
        member_inputs.append(
            {
                "memberId": mid, "displayName": m["displayName"],
                "skipped": bool(skip), "skipReason": skip["reason"] if skip else None,
                "habits": mh,
            }
        )
    return {"streakBefore": streak_before, "date": date, "members": member_inputs}


def confirm_room(meta: dict, date: str) -> dict | None:
    """1 ルームを確定する。既に確定済みなら None を返す（冪等）。"""
    room_id = meta["roomId"]
    existing = db.get_item(room_id, db.sk_result(date))
    if existing and existing.get("locked"):
        return None  # 既に確定済み → 何もしない

    streak_before = int(meta.get("solidarityStreak", 0))
    judged = judge_room(_build_judge_input(room_id, date, streak_before))

    result_item = {
        "PK": db.pk(room_id), "SK": db.sk_result(date),
        "date": date, "status": judged["status"], "streakAfter": judged["streakAfter"],
        "doneMembers": judged["doneMembers"], "skippedMembers": judged["skippedMembers"],
        "incompleteMembers": judged["incompleteMembers"],
        "locked": True, "confirmedAt": iso_utc(),
        "discordStatus": "pending",  # discordNotifiedAt は送信成功時に初めて付与
    }
    db.put_item(result_item)
    # ストリークを META へ反映。
    db.update_attributes(room_id, "META", {"solidarityStreak": judged["streakAfter"]})
    return result_item


def notify_room(meta: dict, result_item: dict) -> None:
    """確定結果を Discord へ通知する（冪等・失敗は記録して継続）。"""
    room_id = meta["roomId"]
    date = result_item["date"]

    if not meta.get("notifyEnabled") or not meta.get("webhookUrl"):
        db.update_attributes(room_id, db.sk_result(date), {"discordStatus": "skipped"})
        return
    # 二重送信防止: 既に送信済みなら何もしない。
    current = db.get_item(room_id, db.sk_result(date))
    if current and current.get("discordNotifiedAt"):
        return

    room_pub = public_room(meta, db.query_prefix(room_id, "MEMBER#"))
    if result_item["status"] == "all_done":
        embed = build_all_done_embed(room_pub, result_item)
    else:
        embed = build_incomplete_embed(room_pub, result_item)
    payload = build_payload(embed)

    try:
        send_discord(meta["webhookUrl"], payload)
        # 条件付き更新で二重送信を防ぐ（discordNotifiedAt 未設定時のみ成功を記録）。
        db.update_attributes(
            room_id, db.sk_result(date),
            {"discordNotifiedAt": iso_utc(), "discordStatus": "sent"},
            condition="attribute_not_exists(discordNotifiedAt)",
        )
    except DiscordSendError as e:
        db.update_attributes(
            room_id, db.sk_result(date),
            {"discordStatus": "failed", "discordError": e.reason[:500]},
        )
    except Exception as e:
        # 条件付き更新の競合など。通知自体は送れている可能性があるため failed にはしない。
        print(f"[WARN] notify_room post-send update failed room={room_id}: {e}")


def lambda_handler(event=None, context=None):
    date = target_date_from_jst_midnight()
    rooms = db.list_active_rooms()
    summary = {"date": date, "processed": 0, "confirmed": 0, "notified_errors": 0}

    for meta in rooms:
        room_id = meta.get("roomId", "?")
        try:
            result_item = confirm_room(meta, date)
            summary["processed"] += 1
            if result_item is None:
                continue  # 冪等スキップ
            summary["confirmed"] += 1
            # 最新 META（ストリーク更新後）を使って通知。
            fresh_meta = db.get_item(room_id, "META") or meta
            notify_room(fresh_meta, result_item)
        except Exception as e:
            # 1 ルームの失敗で全体を止めない。
            summary["notified_errors"] += 1
            print(f"[ERROR] confirm failed room={room_id}: {type(e).__name__}: {e}")

    print(f"[INFO] confirm summary: {summary}")
    return summary
