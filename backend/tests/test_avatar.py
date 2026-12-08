"""アバター（メンバーアイコン）のバリデーションとサービスのテスト。"""

import pytest

from common import validate, service
from common.responses import ApiError
from fake_db import install

JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD"
WEBP = "data:image/webp;base64,UklGRhIAAABXRUJQVlA4"


# ---------- バリデーション ----------
def test_valid_initial_and_emoji():
    assert validate.validate_avatar({"type": "initial", "color": "sky"})
    assert validate.validate_avatar({"type": "emoji", "color": "mint", "emoji": "🔥"})


def test_invalid_color_and_emoji_rejected():
    assert not validate.validate_avatar({"type": "initial", "color": "rainbow"})
    assert not validate.validate_avatar({"type": "emoji", "color": "sky", "emoji": "😈"})


def test_valid_image_jpeg_webp():
    assert validate.is_valid_avatar_image(JPEG)
    assert validate.is_valid_avatar_image(WEBP)
    assert validate.validate_avatar({"type": "image", "image": JPEG})


def test_svg_and_url_and_png_rejected():
    # SVG は XSS 防止のため拒否。
    assert not validate.is_valid_avatar_image("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")
    # 任意 URL は SSRF 防止のため拒否。
    assert not validate.is_valid_avatar_image("https://evil.example/a.jpg")
    # PNG は許可形式外（JPEG/WebP のみ）。
    assert not validate.is_valid_avatar_image("data:image/png;base64,iVBORw0KGgo=")
    # base64 以外の文字が混じる場合も拒否。
    assert not validate.is_valid_avatar_image("data:image/jpeg;base64,<script>")


def test_image_length_limit():
    too_long = "data:image/jpeg;base64," + ("A" * validate.AVATAR_IMAGE_MAX_LEN)
    assert not validate.is_valid_avatar_image(too_long)


def test_sanitize_strips_extra_keys():
    out = validate.sanitize_avatar(
        {"type": "initial", "color": "sky", "evil": "<script>", "image": JPEG}
    )
    assert out == {"type": "initial", "color": "sky"}
    assert validate.sanitize_avatar({"type": "bad"}) is None
    assert validate.sanitize_avatar(None) is None


# ---------- サービス ----------
@pytest.fixture
def ctx(monkeypatch):
    fake = install(monkeypatch, service)
    room = service.create_room(
        {"roomName": "部", "ownerDisplayName": "たろう", "passcode": "1234",
         "avatar": {"type": "emoji", "color": "sky", "emoji": "🔥"}}
    )
    return fake, room, room["session"]["memberToken"]


def test_create_room_stores_initial_avatar(ctx):
    _, room, _ = ctx
    me = next(m for m in room["members"] if m["memberId"] == room["session"]["memberId"])
    assert me["avatar"] == {"type": "emoji", "color": "sky", "emoji": "🔥"}


def test_update_avatar_persists_and_is_public(ctx):
    fake, room, token = ctx
    rid = room["roomId"]
    service.update_avatar(rid, token, {"type": "image", "image": JPEG})
    pub = service.get_room(rid)
    me = next(m for m in pub["members"] if m["memberId"] == room["session"]["memberId"])
    assert me["avatar"]["type"] == "image"
    assert me["avatar"]["image"] == JPEG


def test_update_avatar_rejects_invalid(ctx):
    _, room, token = ctx
    rid = room["roomId"]
    with pytest.raises(ApiError) as ei:
        service.update_avatar(rid, token, {"type": "image", "image": "https://evil.example/x"})
    assert ei.value.status == 400


def test_viewer_cannot_update_avatar(ctx):
    _, room, _ = ctx
    with pytest.raises(ApiError) as ei:
        service.update_avatar(room["roomId"], None, {"type": "initial", "color": "sky"})
    assert ei.value.status == 403


def test_reset_avatar(ctx):
    fake, room, token = ctx
    rid = room["roomId"]
    service.reset_avatar(rid, token)
    pub = service.get_room(rid)
    me = next(m for m in pub["members"] if m["memberId"] == room["session"]["memberId"])
    assert me["avatar"] is None
