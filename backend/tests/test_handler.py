"""API ハンドラ（ルーター）の疎通テスト。FakeDb 上で主要ルートを検証する。"""

import json

import pytest

from api import handler
from common import service
from fake_db import install


@pytest.fixture(autouse=True)
def fake(monkeypatch):
    return install(monkeypatch, service)


def _event(method, path, body=None, headers=None, qs=None):
    return {
        "requestContext": {"http": {"method": method, "path": path}},
        "rawPath": path,
        "headers": headers or {},
        "queryStringParameters": qs or {},
        "body": json.dumps(body) if body is not None else None,
    }


def _body(resp):
    return json.loads(resp["body"])


def test_create_room_route():
    resp = handler.lambda_handler(
        _event("POST", "/rooms", {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"})
    )
    assert resp["statusCode"] == 201
    data = _body(resp)
    assert data["roomId"] and data["session"]["memberToken"]


def test_options_preflight():
    resp = handler.lambda_handler(_event("OPTIONS", "/rooms"))
    assert resp["statusCode"] == 204
    assert "Access-Control-Allow-Origin" in resp["headers"]


def test_unknown_route_404():
    resp = handler.lambda_handler(_event("GET", "/nope"))
    assert resp["statusCode"] == 404


def test_full_flow_via_handler():
    create = _body(handler.lambda_handler(
        _event("POST", "/rooms", {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"})
    ))
    rid = create["roomId"]
    token = create["session"]["memberToken"]
    hdr = {"X-Member-Token": token}

    # 習慣作成。
    hresp = handler.lambda_handler(
        _event("POST", f"/rooms/{rid}/habits", {"name": "読書", "type": "check", "required": True}, hdr)
    )
    assert hresp["statusCode"] == 201
    habit_id = _body(hresp)["habitId"]

    # 記録。
    presp = handler.lambda_handler(
        _event("PUT", f"/rooms/{rid}/entries/{habit_id}", {"done": True}, hdr, {"date": "2026-12-08"})
    )
    assert presp["statusCode"] == 200

    # 閲覧者（トークンなし）は習慣作成不可。
    vresp = handler.lambda_handler(
        _event("POST", f"/rooms/{rid}/habits", {"name": "x", "type": "check"}, {})
    )
    assert vresp["statusCode"] == 403


def test_webhook_route_rejects_invalid_url():
    create = _body(handler.lambda_handler(
        _event("POST", "/rooms", {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"})
    ))
    rid = create["roomId"]
    hdr = {"X-Member-Token": create["session"]["memberToken"]}
    resp = handler.lambda_handler(
        _event("PUT", f"/rooms/{rid}/webhook", {"webhookUrl": "https://evil.example/x"}, hdr)
    )
    assert resp["statusCode"] == 400
    assert _body(resp)["error"]["code"] == "INVALID_WEBHOOK_URL"


def test_avatar_routes_via_handler():
    create = _body(handler.lambda_handler(
        _event("POST", "/rooms", {"roomName": "部", "ownerDisplayName": "o", "passcode": "1234"})
    ))
    rid = create["roomId"]
    hdr = {"X-Member-Token": create["session"]["memberToken"]}

    # 正常: emoji アバターを設定。
    ok = handler.lambda_handler(
        _event("PATCH", f"/rooms/{rid}/members/me/avatar",
               {"avatar": {"type": "emoji", "color": "sky", "emoji": "🔥"}}, hdr)
    )
    assert ok["statusCode"] == 200

    # 不正: SVG 画像は拒否。
    bad = handler.lambda_handler(
        _event("PATCH", f"/rooms/{rid}/members/me/avatar",
               {"avatar": {"type": "image", "image": "data:image/svg+xml;base64,PHN2Zz4="}}, hdr)
    )
    assert bad["statusCode"] == 400

    # 閲覧者（トークンなし）は変更不可。
    viewer = handler.lambda_handler(
        _event("PATCH", f"/rooms/{rid}/members/me/avatar",
               {"avatar": {"type": "initial", "color": "sky"}}, {})
    )
    assert viewer["statusCode"] == 403

    # リセット。
    reset = handler.lambda_handler(_event("DELETE", f"/rooms/{rid}/members/me/avatar", None, hdr))
    assert reset["statusCode"] == 200
    assert _body(reset)["avatar"] is None
