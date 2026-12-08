"""確定ロックのテスト（task 17）。

確定済み（RESULT.locked=true）の日付への記録更新・スキップが 409 LOCKED に
なることを FakeDb で検証する。認証フロー・閲覧者拒否も併せて確認する。
"""

import pytest

from common import service
from common.responses import ApiError
from fake_db import install


@pytest.fixture
def ctx(monkeypatch):
    fake = install(monkeypatch, service)
    room = service.create_room(
        {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"}
    )
    token = room["session"]["memberToken"]
    habit = service.create_habit(room["roomId"], token, {"name": "朝ラン", "type": "check", "required": True})
    return fake, room, token, habit


def test_viewer_cannot_create_habit(ctx):
    _, room, _, _ = ctx
    with pytest.raises(ApiError) as ei:
        service.create_habit(room["roomId"], None, {"name": "x", "type": "check"})
    assert ei.value.status == 403


def test_put_entry_then_lock_rejects(ctx):
    fake, room, token, habit = ctx
    rid = room["roomId"]
    service.put_entry(rid, token, habit["habitId"], "2026-12-08", {"done": True})
    # 確定済みにする。
    fake.put_item({"PK": fake.pk(rid), "SK": fake.sk_result("2026-12-08"),
                   "date": "2026-12-08", "status": "all_done", "locked": True})
    with pytest.raises(ApiError) as ei:
        service.put_entry(rid, token, habit["habitId"], "2026-12-08", {"done": False})
    assert ei.value.status == 409 and ei.value.code == "LOCKED"


def test_skip_on_locked_day_rejected(ctx):
    fake, room, token, _ = ctx
    rid = room["roomId"]
    fake.put_item({"PK": fake.pk(rid), "SK": fake.sk_result("2026-12-08"),
                   "date": "2026-12-08", "status": "all_done", "locked": True})
    with pytest.raises(ApiError) as ei:
        service.create_skip(rid, token, {"date": "2026-12-08", "reason": "出張"})
    assert ei.value.code == "LOCKED"


def test_skip_limit_two_per_month(ctx):
    _, room, token, _ = ctx
    rid = room["roomId"]
    service.create_skip(rid, token, {"date": "2026-12-01", "reason": "a"})
    service.create_skip(rid, token, {"date": "2026-12-02", "reason": "b"})
    with pytest.raises(ApiError) as ei:
        service.create_skip(rid, token, {"date": "2026-12-03", "reason": "c"})
    assert ei.value.code == "SKIP_LIMIT_EXCEEDED"


def test_webhook_owner_only_and_masked(ctx):
    _, room, token, _ = ctx
    rid = room["roomId"]
    # 不正URL。
    with pytest.raises(ApiError) as ei:
        service.put_webhook(rid, token, "https://example.com/x")
    assert ei.value.code == "INVALID_WEBHOOK_URL"
    # 正常。
    res = service.put_webhook(rid, token, "https://discord.com/api/webhooks/123/abcDEFG")
    assert res["webhookConfigured"] and res["webhookTail"] == "...****DEFG"
    # 取得APIは全文を返さない。
    pub = service.get_room(rid)
    assert pub["webhookConfigured"] and "webhookUrl" not in pub


def test_passcode_and_token_are_hashed(ctx):
    fake, room, token, _ = ctx
    rid = room["roomId"]
    mid = room["session"]["memberId"]
    member = fake.get_item(rid, fake.sk_member(mid))
    # パスコード平文は保存されない。
    assert "passcode" not in member
    assert member["passcodeHash"] != "1234"
    assert "passcodeSalt" in member
    # トークン本体は保存されず、ハッシュのみ。
    tokens = fake.query_prefix(rid, f"TOKEN#{mid}#")
    assert len(tokens) == 1
    assert tokens[0]["tokenHash"] != token
    assert "token" not in tokens[0] and "memberToken" not in tokens[0]
