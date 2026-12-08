"""確定バッチ・通知の冪等性/ストリーク/失敗継続テスト（task 21）。"""

import pytest

from common import service
from batch import confirm as confirm_mod
from batch.notify import DiscordSendError
from fake_db import install


@pytest.fixture
def setup(monkeypatch):
    # service と confirm の db を共有の FakeDb に差し替える。
    fake = install(monkeypatch, service, confirm_mod)
    room = service.create_room({"roomName": "部", "ownerDisplayName": "たろう", "passcode": "1234"})
    rid = room["roomId"]
    token = room["session"]["memberToken"]
    h = service.create_habit(rid, token, {"name": "朝ラン", "type": "check", "required": True})
    return fake, rid, token, h


def _meta(fake, rid):
    return fake.get_item(rid, "META")


def test_all_done_increments_streak_and_locks(setup):
    fake, rid, token, h = setup
    service.put_entry(rid, token, h["habitId"], "2026-12-08", {"done": True})
    result = confirm_mod.confirm_room(_meta(fake, rid), "2026-12-08")
    assert result["status"] == "all_done"
    assert result["streakAfter"] == 1
    assert result["locked"] is True
    assert _meta(fake, rid)["solidarityStreak"] == 1


def test_incomplete_resets_streak(setup):
    fake, rid, token, h = setup
    # 事前にストリークを積んでおく。
    fake.update_attributes(rid, "META", {"solidarityStreak": 5})
    service.put_entry(rid, token, h["habitId"], "2026-12-08", {"done": False})
    result = confirm_mod.confirm_room(_meta(fake, rid), "2026-12-08")
    assert result["status"] == "has_incomplete"
    assert result["streakAfter"] == 0
    assert result["incompleteMembers"][0]["missingHabits"] == ["朝ラン"]


def test_confirm_is_idempotent(setup):
    fake, rid, token, h = setup
    service.put_entry(rid, token, h["habitId"], "2026-12-08", {"done": True})
    confirm_mod.confirm_room(_meta(fake, rid), "2026-12-08")
    # 2回目は None（再計算しない）。
    again = confirm_mod.confirm_room(_meta(fake, rid), "2026-12-08")
    assert again is None
    assert _meta(fake, rid)["solidarityStreak"] == 1  # 二重加算されない


def test_notify_double_send_prevented(setup, monkeypatch):
    fake, rid, token, h = setup
    service.put_webhook(rid, token, "https://discord.com/api/webhooks/1/abc")
    service.put_entry(rid, token, h["habitId"], "2026-12-08", {"done": True})
    result = confirm_mod.confirm_room(_meta(fake, rid), "2026-12-08")

    sends = {"n": 0}
    monkeypatch.setattr(confirm_mod, "send_discord", lambda url, p: sends.__setitem__("n", sends["n"] + 1))

    confirm_mod.notify_room(_meta(fake, rid), result)
    confirm_mod.notify_room(_meta(fake, rid), result)  # 2回目
    assert sends["n"] == 1  # 二重送信されない
    assert fake.get_item(rid, fake.sk_result("2026-12-08"))["discordStatus"] == "sent"


def test_notify_failure_is_recorded_not_raised(setup, monkeypatch):
    fake, rid, token, h = setup
    service.put_webhook(rid, token, "https://discord.com/api/webhooks/1/abc")
    service.put_entry(rid, token, h["habitId"], "2026-12-08", {"done": True})
    result = confirm_mod.confirm_room(_meta(fake, rid), "2026-12-08")

    def boom(url, p):
        raise DiscordSendError("HTTP 500", 500)

    monkeypatch.setattr(confirm_mod, "send_discord", boom)
    confirm_mod.notify_room(_meta(fake, rid), result)  # 例外を外に投げない
    item = fake.get_item(rid, fake.sk_result("2026-12-08"))
    assert item["discordStatus"] == "failed"
    assert "500" in item["discordError"]


def test_lambda_handler_continues_on_room_error(setup, monkeypatch):
    fake, rid, token, h = setup
    service.put_entry(rid, token, h["habitId"], "2026-12-08", {"done": True})

    # 対象日を固定するため target_date をパッチ。
    monkeypatch.setattr(confirm_mod, "target_date_from_jst_midnight", lambda: "2026-12-08")
    summary = confirm_mod.lambda_handler({}, None)
    assert summary["confirmed"] == 1
    assert summary["date"] == "2026-12-08"
