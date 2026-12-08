"""dates.py の JST 日付ロジックのテスト。"""

from datetime import datetime, timezone

from common import dates


def test_jst_date_str_crosses_midnight():
    # UTC 2026-12-08 15:30 は JST では 2026-12-09 00:30。
    dt = datetime(2026, 12, 8, 15, 30, tzinfo=timezone.utc)
    assert dates.jst_date_str(dt) == "2026-12-09"


def test_jst_date_str_before_midnight():
    # UTC 2026-12-08 14:00 は JST 2026-12-08 23:00（同日）。
    dt = datetime(2026, 12, 8, 14, 0, tzinfo=timezone.utc)
    assert dates.jst_date_str(dt) == "2026-12-08"


def test_target_date_is_previous_jst_day():
    # JST 2026-12-09 00:00 = UTC 2026-12-08 15:00 起動 → 対象は前日 12-08。
    dt = datetime(2026, 12, 8, 15, 0, tzinfo=timezone.utc)
    assert dates.target_date_from_jst_midnight(dt) == "2026-12-08"


def test_previous_date_month_boundary():
    assert dates.previous_date("2026-01-01") == "2025-12-31"


def test_month_of_date():
    assert dates.month_of_date("2026-12-08") == "2026-12"


def test_iso_utc_format():
    dt = datetime(2026, 12, 8, 15, 0, tzinfo=timezone.utc)
    assert dates.iso_utc(dt) == "2026-12-08T15:00:00Z"


def test_seconds_until_jst_midnight():
    # JST 23:00 ちょうど → 残り 3600 秒。
    dt = datetime(2026, 12, 8, 14, 0, tzinfo=timezone.utc)  # = JST 23:00
    assert dates.seconds_until_jst_midnight(dt) == 3600


def test_day_of_week_jst():
    # 2026-12-08 は火曜 → weekday()==1。
    assert dates.day_of_week_jst("2026-12-08") == 1
