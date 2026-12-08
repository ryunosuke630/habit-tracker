"""習慣の実施曜日（daysOfWeek）のバリデーション・判定・サービスのテスト。"""

import pytest

from common import validate, service
from common import judge as judge_mod
from common.responses import ApiError
from fake_db import install


# ---------- バリデーション ----------
def test_valid_days_of_week():
    assert validate.validate_days_of_week(None)      # 毎日
    assert validate.validate_days_of_week([0])
    assert validate.validate_days_of_week([1, 2, 3, 4, 5])
    assert validate.validate_days_of_week([0, 6])
    assert validate.validate_days_of_week([6, 5, 4, 3, 2, 1, 0])  # 順不同


def test_invalid_days_of_week():
    assert not validate.validate_days_of_week([])          # 空は不可
    assert not validate.validate_days_of_week([7])         # 範囲外
    assert not validate.validate_days_of_week([-1])        # 範囲外
    assert not validate.validate_days_of_week([1, 1])      # 重複
    assert not validate.validate_days_of_week([1.5])       # 小数
    assert not validate.validate_days_of_week(["1"])       # 文字列
    assert not validate.validate_days_of_week([True])      # bool
    assert not validate.validate_days_of_week(3)           # 配列でない


def test_normalize_sorts():
    assert validate.normalize_days_of_week([5, 1, 3]) == [1, 3, 5]
    assert validate.normalize_days_of_week(None) is None


def test_day_index_of():
    # 2026-12-06 は日曜(0)、12-08 は火曜(2)、12-12 は土曜(6)。
    assert validate.day_index_of("2026-12-06") == 0
    assert validate.day_index_of("2026-12-08") == 2
    assert validate.day_index_of("2026-12-12") == 6


def test_habit_applies_on():
    weekday = {"daysOfWeek": [1, 2, 3, 4, 5]}
    assert validate.habit_applies_on(weekday, "2026-12-08")      # 火
    assert not validate.habit_applies_on(weekday, "2026-12-06")  # 日
    assert validate.habit_applies_on({"daysOfWeek": None}, "2026-12-06")  # 毎日
    assert validate.habit_applies_on({}, "2026-12-06")  # 未指定=毎日


# ---------- 判定（date 連携）----------
def test_judge_excludes_rest_day():
    inp = {
        "streakBefore": 0, "date": "2026-12-06",  # 日曜
        "members": [{
            "memberId": "m1", "displayName": "た", "skipped": False,
            "habits": [{"name": "平日ラン", "type": "check", "required": True,
                        "archived": False, "daysOfWeek": [1, 2, 3, 4, 5], "done": False}],
        }],
    }
    out = judge_mod.judge_room(inp)
    assert out["status"] == "all_done"  # 休みのため達成扱い
    assert out["doneMembers"] == ["た"]


# ---------- サービス ----------
@pytest.fixture
def ctx(monkeypatch):
    fake = install(monkeypatch, service)
    room = service.create_room({"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"})
    return fake, room, room["session"]["memberToken"]


def test_create_habit_with_days(ctx):
    _, room, token = ctx
    h = service.create_habit(room["roomId"], token,
                             {"name": "平日ラン", "type": "check", "daysOfWeek": [5, 1, 3]})
    assert h["daysOfWeek"] == [1, 3, 5]  # 正規化（昇順）


def test_create_habit_invalid_days_rejected(ctx):
    _, room, token = ctx
    with pytest.raises(ApiError) as ei:
        service.create_habit(room["roomId"], token,
                             {"name": "x", "type": "check", "daysOfWeek": [7]})
    assert ei.value.status == 400
    with pytest.raises(ApiError):
        service.create_habit(room["roomId"], token,
                             {"name": "x", "type": "check", "daysOfWeek": []})


def test_update_habit_days(ctx):
    _, room, token = ctx
    rid = room["roomId"]
    h = service.create_habit(rid, token, {"name": "ラン", "type": "check"})
    assert h["daysOfWeek"] is None  # 既定は毎日
    updated = service.update_habit(rid, token, h["habitId"], {"daysOfWeek": [0, 6]})
    assert updated["daysOfWeek"] == [0, 6]
    with pytest.raises(ApiError):
        service.update_habit(rid, token, h["habitId"], {"daysOfWeek": [1, 1]})
