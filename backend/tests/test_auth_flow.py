"""認証・トークン運用のテスト（多端末・再認証・ログアウト・パスコード変更）。"""

import pytest

from common import auth, service
from common.responses import ApiError
from fake_db import install


@pytest.fixture
def ctx(monkeypatch):
    fake = install(monkeypatch, service)
    room = service.create_room({"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"})
    return fake, room


def test_hash_roundtrip():
    h, salt = auth.hash_passcode("1234")
    assert auth.verify_passcode("1234", h, salt)
    assert not auth.verify_passcode("9999", h, salt)
    tok = auth.generate_member_token()
    assert auth.verify_token(tok, auth.hash_token(tok))


def test_multi_device_tokens_coexist(ctx):
    fake, room = ctx
    rid = room["roomId"]
    mid = room["session"]["memberId"]
    first = room["session"]["memberToken"]
    # 別端末から再認証（トークン追加）。
    second = service.auth_member(rid, {"memberId": mid, "passcode": "1234"})["session"]["memberToken"]
    assert first != second
    # どちらのトークンでも操作できる。
    service.create_habit(rid, first, {"name": "a", "type": "check"})
    service.create_habit(rid, second, {"name": "b", "type": "check"})
    tokens = fake.query_prefix(rid, f"TOKEN#{mid}#")
    assert len(tokens) == 2


def test_wrong_passcode_and_rate_limit(ctx):
    _, room = ctx
    rid = room["roomId"]
    mid = room["session"]["memberId"]
    for _ in range(5):
        with pytest.raises(ApiError):
            service.auth_member(rid, {"memberId": mid, "passcode": "0000"})
    # 6回目はロックで 429。
    with pytest.raises(ApiError) as ei:
        service.auth_member(rid, {"memberId": mid, "passcode": "1234"})
    assert ei.value.status == 429


def test_logout_current_only_removes_one(ctx):
    fake, room = ctx
    rid = room["roomId"]
    mid = room["session"]["memberId"]
    first = room["session"]["memberToken"]
    service.auth_member(rid, {"memberId": mid, "passcode": "1234"})  # 2本目
    service.logout_current(rid, first)
    tokens = fake.query_prefix(rid, f"TOKEN#{mid}#")
    assert len(tokens) == 1  # 1本だけ失効


def test_logout_all(ctx):
    fake, room = ctx
    rid = room["roomId"]
    mid = room["session"]["memberId"]
    service.auth_member(rid, {"memberId": mid, "passcode": "1234"})
    service.logout_all(rid, room["session"]["memberToken"])
    assert fake.query_prefix(rid, f"TOKEN#{mid}#") == []


def test_change_passcode_invalidates_other_devices(ctx):
    fake, room = ctx
    rid = room["roomId"]
    mid = room["session"]["memberId"]
    first = room["session"]["memberToken"]
    service.auth_member(rid, {"memberId": mid, "passcode": "1234"})  # 2本目
    service.change_passcode(rid, first, {"current": "1234", "next": "5678"})
    # 現端末(first)のみ残る。
    tokens = fake.query_prefix(rid, f"TOKEN#{mid}#")
    assert len(tokens) == 1
    # 新パスコードで認証できる。
    service.auth_member(rid, {"memberId": mid, "passcode": "5678"})
