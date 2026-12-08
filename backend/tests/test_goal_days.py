"""目標継続日数（goalDays）のバリデーション・サービス・進捗のテスト。"""

import pytest

from common import validate, service
from common import embed as embed_mod
from common.responses import ApiError
from fake_db import install


# ---------- バリデーション ----------
def test_valid_goal_days():
    assert validate.validate_goal_days(None)
    assert validate.validate_goal_days(1)
    assert validate.validate_goal_days(30)
    assert validate.validate_goal_days(365)


def test_invalid_goal_days():
    assert not validate.validate_goal_days(0)
    assert not validate.validate_goal_days(-5)
    assert not validate.validate_goal_days(366)
    assert not validate.validate_goal_days(14.5)
    assert not validate.validate_goal_days("30")
    assert not validate.validate_goal_days(True)  # bool は拒否


# ---------- 進捗計算 ----------
def test_goal_progress():
    assert embed_mod.goal_progress(5, None) is None
    p = embed_mod.goal_progress(5, 30)
    assert p == {"goalDays": 30, "streak": 5, "remaining": 25, "reached": False}
    p2 = embed_mod.goal_progress(30, 30)
    assert p2["reached"] and p2["remaining"] == 0
    p3 = embed_mod.goal_progress(40, 30)
    assert p3["reached"] and p3["remaining"] == 0


# ---------- サービス ----------
@pytest.fixture
def fake(monkeypatch):
    return install(monkeypatch, service)


def test_create_room_with_goal(fake):
    room = service.create_room(
        {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234", "goalDays": 30}
    )
    assert room["goalDays"] == 30
    assert room["settings"]["goalDays"] == 30


def test_create_room_infinite_goal(fake):
    room = service.create_room(
        {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234", "goalDays": None}
    )
    assert room["goalDays"] is None


def test_create_room_invalid_goal_rejected(fake):
    with pytest.raises(ApiError) as ei:
        service.create_room(
            {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234", "goalDays": 0}
        )
    assert ei.value.status == 400
    with pytest.raises(ApiError):
        service.create_room(
            {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234", "goalDays": 400}
        )


def test_owner_can_update_goal(fake):
    room = service.create_room(
        {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234", "goalDays": 14}
    )
    rid = room["roomId"]
    token = room["session"]["memberToken"]
    updated = service.update_settings(rid, token, {"goalDays": 30})
    assert updated["goalDays"] == 30
    # 無期限へ変更。
    updated2 = service.update_settings(rid, token, {"goalDays": None})
    assert updated2["goalDays"] is None


def test_update_goal_invalid_rejected(fake):
    room = service.create_room(
        {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"}
    )
    rid = room["roomId"]
    token = room["session"]["memberToken"]
    with pytest.raises(ApiError) as ei:
        service.update_settings(rid, token, {"goalDays": -1})
    assert ei.value.status == 400


def test_non_owner_cannot_update_goal(fake):
    owner = service.create_room(
        {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234", "goalDays": 14}
    )
    rid = owner["roomId"]
    member = service.join_room(rid, {"displayName": "m", "passcode": "5678"})
    mtoken = member["session"]["memberToken"]
    # 一般メンバーは設定変更不可（owner 限定）。
    with pytest.raises(ApiError) as ei:
        service.update_settings(rid, mtoken, {"goalDays": 30})
    assert ei.value.status == 403
    # 閲覧者（未認証）も拒否。
    with pytest.raises(ApiError) as ei2:
        service.update_settings(rid, None, {"goalDays": 30})
    assert ei2.value.status in (401, 403)
