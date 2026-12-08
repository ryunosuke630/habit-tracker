"""ワンタップリアクションと「つつく」機能のテスト。"""

import pytest

from common import service, validate
from common.responses import ApiError
from batch import notify as notify_mod
from fake_db import install


@pytest.fixture
def ctx(monkeypatch):
    fake = install(monkeypatch, service)
    owner = service.create_room(
        {"roomName": "部", "ownerDisplayName": "オーナー", "passcode": "1234"}
    )
    rid = owner["roomId"]
    otoken = owner["session"]["memberToken"]
    # 必須習慣（毎日・未達）を持つ別メンバーを参加させる。
    member = service.join_room(rid, {"displayName": "はなこ", "passcode": "5678"})
    mtoken = member["session"]["memberToken"]
    mid = member["session"]["memberId"]
    service.create_habit(rid, mtoken, {"name": "朝ラン", "type": "check", "required": True})
    return fake, rid, owner, otoken, member, mtoken, mid


DATE = "2026-12-08"


# ---------- リアクション ----------
def test_reaction_toggle_on_off(ctx):
    _, rid, owner, otoken, member, mtoken, mid = ctx
    # オーナーがはなこに🔥。
    r1 = service.toggle_reaction(rid, otoken, DATE, {"targetMemberId": mid, "emoji": "🔥"})
    assert r1["active"] is True
    assert mid in r1["reactions"] and r1["reactions"][mid]["🔥"] == [owner["session"]["memberId"]]
    # もう一度押すと取り消し。
    r2 = service.toggle_reaction(rid, otoken, DATE, {"targetMemberId": mid, "emoji": "🔥"})
    assert r2["active"] is False
    assert r2["reactions"].get(mid, {}).get("🔥", []) == []


def test_reaction_invalid_emoji_rejected(ctx):
    _, rid, owner, otoken, member, mtoken, mid = ctx
    with pytest.raises(ApiError) as ei:
        service.toggle_reaction(rid, otoken, DATE, {"targetMemberId": mid, "emoji": "😈"})
    assert ei.value.status == 400


def test_reaction_viewer_rejected(ctx):
    _, rid, owner, otoken, member, mtoken, mid = ctx
    with pytest.raises(ApiError) as ei:
        service.toggle_reaction(rid, None, DATE, {"targetMemberId": mid, "emoji": "🔥"})
    assert ei.value.status == 403


def test_reaction_allowed_after_lock(ctx):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    # 確定済みにする。
    fake.put_item({"PK": fake.pk(rid), "SK": fake.sk_result(DATE),
                   "date": DATE, "status": "has_incomplete", "locked": True})
    # ロック後でもリアクションは可能。
    r = service.toggle_reaction(rid, otoken, DATE, {"targetMemberId": mid, "emoji": "👏"})
    assert r["active"] is True


def test_get_reactions_public(ctx):
    _, rid, owner, otoken, member, mtoken, mid = ctx
    service.toggle_reaction(rid, otoken, DATE, {"targetMemberId": mid, "emoji": "✨"})
    # 閲覧（未認証）でも集計は取得できる。
    agg = service.get_reactions(rid, DATE)
    assert agg[mid]["✨"] == [owner["session"]["memberId"]]


# ---------- つつく ----------
def _set_webhook(rid, otoken):
    service.put_webhook(rid, otoken, "https://discord.com/api/webhooks/123/abc")


def test_poke_sends_and_limits_once_per_day(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    _set_webhook(rid, otoken)
    sends = {"n": 0}
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: sends.__setitem__("n", sends["n"] + 1))

    res = service.poke_member(rid, otoken, {"targetMemberId": mid, "date": DATE})
    assert res["poked"] and res["sent"] and sends["n"] == 1
    # 2回目は 429 で拒否。
    with pytest.raises(ApiError) as ei:
        service.poke_member(rid, otoken, {"targetMemberId": mid, "date": DATE})
    assert ei.value.status == 429
    assert sends["n"] == 1  # 再送されない


def test_poke_self_rejected(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    _set_webhook(rid, otoken)
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: None)
    with pytest.raises(ApiError) as ei:
        service.poke_member(rid, otoken, {"targetMemberId": owner["session"]["memberId"], "date": DATE})
    assert ei.value.status == 400


def test_poke_done_member_rejected(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    _set_webhook(rid, otoken)
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: None)
    # はなこの必須習慣を達成させる。
    habits = [h for h in fake.query_prefix(rid, "HABIT#") if h["memberId"] == mid]
    service.put_entry(rid, mtoken, habits[0]["habitId"], DATE, {"done": True})
    with pytest.raises(ApiError) as ei:
        service.poke_member(rid, otoken, {"targetMemberId": mid, "date": DATE})
    assert ei.value.code == "ALREADY_DONE"


def test_poke_viewer_rejected(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    _set_webhook(rid, otoken)
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: None)
    with pytest.raises(ApiError) as ei:
        service.poke_member(rid, None, {"targetMemberId": mid, "date": DATE})
    assert ei.value.status == 403


def test_poke_locked_rejected(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    _set_webhook(rid, otoken)
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: None)
    fake.put_item({"PK": fake.pk(rid), "SK": fake.sk_result(DATE),
                   "date": DATE, "status": "has_incomplete", "locked": True})
    with pytest.raises(ApiError) as ei:
        service.poke_member(rid, otoken, {"targetMemberId": mid, "date": DATE})
    assert ei.value.code == "LOCKED"


def test_poke_without_webhook_rejected(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: None)
    # Webhook 未設定。
    with pytest.raises(ApiError) as ei:
        service.poke_member(rid, otoken, {"targetMemberId": mid, "date": DATE})
    assert ei.value.code == "WEBHOOK_NOT_CONFIGURED"


def test_list_pokes(ctx, monkeypatch):
    fake, rid, owner, otoken, member, mtoken, mid = ctx
    _set_webhook(rid, otoken)
    monkeypatch.setattr(notify_mod, "send_discord", lambda u, p: None)
    service.poke_member(rid, otoken, {"targetMemberId": mid, "date": DATE})
    out = service.list_pokes(rid, otoken, DATE)
    assert out["pokedTargets"] == [mid]
