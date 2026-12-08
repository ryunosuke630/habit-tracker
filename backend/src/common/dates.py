"""JST（Asia/Tokyo, UTC+9）基準の日付ユーティリティ。

このアプリの「1日」はすべて JST 00:00:00 〜 翌 00:00:00 未満で定義する。
日付キーは ``YYYY-MM-DD``（JST）の文字列で統一し、タイムスタンプの保存は
UTC の ISO 8601（末尾 ``Z``）で行う。
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

# JST は UTC+9 の固定オフセット（サマータイムなし）。
JST = timezone(timedelta(hours=9))


def now_utc() -> datetime:
    """現在時刻を UTC の aware な datetime で返す。"""
    return datetime.now(timezone.utc)


def to_jst(dt: datetime) -> datetime:
    """任意の datetime を JST に変換する（naive は UTC とみなす）。"""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(JST)


def jst_date_str(dt: datetime | None = None) -> str:
    """与えた時刻（既定は現在）の JST 日付を ``YYYY-MM-DD`` で返す。"""
    dt = dt or now_utc()
    return to_jst(dt).strftime("%Y-%m-%d")


def jst_month_str(dt: datetime | None = None) -> str:
    """与えた時刻（既定は現在）の JST 月を ``YYYY-MM`` で返す。"""
    dt = dt or now_utc()
    return to_jst(dt).strftime("%Y-%m")


def month_of_date(date_str: str) -> str:
    """``YYYY-MM-DD`` から ``YYYY-MM`` を取り出す。"""
    return date_str[:7]


def previous_date(date_str: str) -> str:
    """``YYYY-MM-DD`` の前日を ``YYYY-MM-DD`` で返す。"""
    d = datetime.strptime(date_str, "%Y-%m-%d").date()
    return (d - timedelta(days=1)).strftime("%Y-%m-%d")


def target_date_from_jst_midnight(dt: datetime | None = None) -> str:
    """00:00（JST）起動時の確定対象日（＝前日, JST基準）を返す。

    例: 2026-12-09 00:00 JST 起動 → 対象日 ``2026-12-08``。
    """
    today_jst = jst_date_str(dt)
    return previous_date(today_jst)


def iso_utc(dt: datetime | None = None) -> str:
    """UTC の ISO 8601（``...Z``）文字列を返す。"""
    dt = dt or now_utc()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def epoch_seconds(dt: datetime) -> int:
    """datetime を Unix 秒（DynamoDB TTL 用）に変換する。"""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def seconds_until_jst_midnight(dt: datetime | None = None) -> int:
    """次の JST 00:00 までの残り秒数（カウントダウン用）。"""
    now_jst = to_jst(dt or now_utc())
    tomorrow = (now_jst + timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return int((tomorrow - now_jst).total_seconds())


def day_of_week_jst(date_str: str) -> int:
    """``YYYY-MM-DD`` の曜日（0=月曜 … 6=日曜）を返す（曜日別達成率用）。"""
    return datetime.strptime(date_str, "%Y-%m-%d").weekday()
