"""ビジネスロジック層。

API ハンドラ（handler.py）から呼ばれ、DynamoDB アクセス（db.py）と
純粋ロジック（judge/validate/auth）を組み合わせて各ユースケースを実現する。
DB アクセスは db モジュール経由のため、テストでは db の関数を差し替えできる。
"""

from __future__ import annotations

from . import auth, db, validate
from .dates import iso_utc, jst_date_str, month_of_date, seconds_until_jst_midnight
from .responses import (
    ApiError,
    forbidden,
    invalid_webhook_url,
    locked,
    not_found,
    rate_limited,
    skip_limit_exceeded,
    unauthorized,
    validation_error,
    viewer_readonly,
)

TOKEN_TTL_DAYS = 90
SKIP_LIMIT_PER_MONTH = 2
AUTH_FAIL_LIMIT = 5
AUTH_LOCK_SECONDS = 15 * 60


# ---------- 公開シリアライズ ----------
def public_room(meta: dict, members: list[dict]) -> dict:
    """ルーム公開情報（Webhook はマスク、URL 全文は返さない）。"""
    return {
        "roomId": meta["roomId"],
        "name": meta["name"],
        "inviteToken": meta["inviteToken"],
        "inviteUrl": f"?room={meta['inviteToken']}",
        "settings": {
            "blurEnabled": bool(meta.get("blurEnabled")),
            "notifyEnabled": bool(meta.get("notifyEnabled")),
            "remindEnabled": bool(meta.get("remindEnabled")),
            "goalDays": meta.get("goalDays"),
        },
        "webhookConfigured": bool(meta.get("webhookUrl")),
        "webhookTail": validate.mask_webhook_tail(meta.get("webhookUrl")) if meta.get("webhookUrl") else "",
        # 目標継続日数（null=無期限）。Embed ビルダーが room.goalDays を参照する。
        "goalDays": meta.get("goalDays"),
        "solidarityStreak": int(meta.get("solidarityStreak", 0)),
        "members": [public_member(m) for m in members],
    }


def public_member(member: dict) -> dict:
    return {
        "memberId": member["memberId"],
        "displayName": member["displayName"],
        "role": member["role"],
        # アバター（未設定なら None＝デフォルトのイニシャル表示）。
        "avatar": member.get("avatar"),
    }


def public_habit(h: dict) -> dict:
    return {
        "habitId": h["habitId"],
        "memberId": h["memberId"],
        "name": h["name"],
        "type": h["type"],
        "required": bool(h["required"]),
        "archived": bool(h.get("archived")),
        "target": h.get("target"),
        # 実施曜日（null=毎日 / 0=日〜6=土 の配列）。
        "daysOfWeek": h.get("daysOfWeek"),
    }


# ---------- 内部ヘルパ ----------
def _get_meta(room_id: str) -> dict:
    meta = db.get_item(room_id, "META")
    if not meta:
        raise not_found("ルームが存在しません")
    return meta


def _get_members(room_id: str) -> list[dict]:
    return db.query_prefix(room_id, "MEMBER#")


def _authenticate(room_id: str, member_token: str | None) -> dict:
    """X-Member-Token から本人（member アイテム）を特定し、スライディング延長する。

    トークンが無効/未提示なら 401（UNAUTHORIZED）または閲覧者扱い。
    """
    if not member_token:
        raise viewer_readonly()
    token_hash = auth.hash_token(member_token)
    # 全メンバーのトークンを走査（友人規模の小テーブル前提）。
    tokens = db.query_prefix(room_id, "TOKEN#")
    match = next((t for t in tokens if t.get("tokenHash") == token_hash), None)
    if not match:
        raise unauthorized("セッションが無効です。再認証してください")
    # スライディング延長（lastUsedAt / expiresAt / ttl を 90 日先へ）。
    ttl = db.ttl_from_now(TOKEN_TTL_DAYS)
    db.update_attributes(
        room_id,
        db.sk_token(match["memberId"], match["tokenId"]),
        {"lastUsedAt": iso_utc(), "ttl": ttl, "expiresAt": iso_utc()},
    )
    member = db.get_item(room_id, db.sk_member(match["memberId"]))
    if not member:
        raise unauthorized("メンバーが存在しません")
    return member


def _require_owner(member: dict) -> None:
    if member.get("role") != "owner":
        raise forbidden("この操作はルーム作成者のみ可能です")


def _issue_token_item(room_id: str, member_id: str) -> str:
    """端末ごとのトークンを発行し、ハッシュを保存して本体を返す。"""
    token = auth.generate_member_token()
    token_id = auth.generate_id("tk")
    ttl = db.ttl_from_now(TOKEN_TTL_DAYS)
    db.put_item(
        {
            "PK": db.pk(room_id),
            "SK": db.sk_token(member_id, token_id),
            "memberId": member_id,
            "tokenId": token_id,
            "tokenHash": auth.hash_token(token),
            "createdAt": iso_utc(),
            "lastUsedAt": iso_utc(),
            "expiresAt": iso_utc(),
            "ttl": ttl,
        }
    )
    return token


def _session(member: dict, token: str) -> dict:
    return {
        "memberId": member["memberId"],
        "memberToken": token,
        "displayName": member["displayName"],
        "role": member["role"],
    }


# ---------- ルーム ----------
def create_room(body: dict) -> dict:
    name = (body.get("roomName") or "").strip()
    display = (body.get("ownerDisplayName") or "").strip()
    passcode = body.get("passcode")
    if not name or not display:
        raise validation_error("ルーム名と表示名は必須です")
    if not validate.validate_passcode(passcode):
        raise validation_error("パスコードは4桁の数字です")
    goal_days = body.get("goalDays")
    if not validate.validate_goal_days(goal_days):
        raise validation_error("目標継続日数は 1〜365 の整数、または無期限（null）にしてください")

    room_id = auth.generate_id("r")
    invite_token = auth.generate_invite_token()
    member_id = auth.generate_id("m")
    pass_hash, salt = auth.hash_passcode(passcode)

    meta = {
        "PK": db.pk(room_id), "SK": "META",
        "roomId": room_id, "name": name, "inviteToken": invite_token,
        "blurEnabled": False, "notifyEnabled": True, "remindEnabled": True,
        "goalDays": validate.normalize_goal_days(goal_days),
        "webhookUrl": "", "solidarityStreak": 0, "createdAt": iso_utc(),
        "GSI1PK": f"TOKEN#{invite_token}", "GSI1SK": f"ROOM#{room_id}",
        "GSI2PK": "ACTIVE", "GSI2SK": f"ROOM#{room_id}",
    }
    db.put_item(meta)
    member = {
        "PK": db.pk(room_id), "SK": db.sk_member(member_id),
        "memberId": member_id, "displayName": display, "role": "owner",
        "passcodeHash": pass_hash, "passcodeSalt": salt, "passcodeVersion": 1,
        "authFailCount": 0, "authLockedUntil": 0, "createdAt": iso_utc(),
        # 作成時の初期アバター（不正値は無視して None＝デフォルト）。
        "avatar": validate.sanitize_avatar(body.get("avatar")),
    }
    db.put_item(member)
    token = _issue_token_item(room_id, member_id)
    return {**public_room(meta, [member]), "session": _session(member, token)}


def get_room(room_id: str) -> dict:
    meta = _get_meta(room_id)
    return public_room(meta, _get_members(room_id))


def get_room_by_token(invite_token: str) -> dict:
    meta = db.find_room_by_invite_token(invite_token)
    if not meta:
        raise not_found("招待リンクが無効です")
    return public_room(meta, _get_members(meta["roomId"]))


# ---------- 参加・認証 ----------
def join_room(room_id: str, body: dict) -> dict:
    meta = _get_meta(room_id)
    display = (body.get("displayName") or "").strip()
    passcode = body.get("passcode")
    if not display:
        raise validation_error("表示名は必須です")
    if not validate.validate_passcode(passcode):
        raise validation_error("パスコードは4桁の数字です")
    member_id = auth.generate_id("m")
    pass_hash, salt = auth.hash_passcode(passcode)
    member = {
        "PK": db.pk(room_id), "SK": db.sk_member(member_id),
        "memberId": member_id, "displayName": display, "role": "member",
        "passcodeHash": pass_hash, "passcodeSalt": salt, "passcodeVersion": 1,
        "authFailCount": 0, "authLockedUntil": 0, "createdAt": iso_utc(),
        # 参加時の初期アバター（不正値は無視して None＝デフォルト）。
        "avatar": validate.sanitize_avatar(body.get("avatar")),
    }
    db.put_item(member)
    token = _issue_token_item(room_id, member_id)
    return {**public_room(meta, _get_members(room_id)), "session": _session(member, token)}


def auth_member(room_id: str, body: dict) -> dict:
    import time as _time

    meta = _get_meta(room_id)
    member_id = body.get("memberId")
    passcode = body.get("passcode")
    member = db.get_item(room_id, db.sk_member(member_id)) if member_id else None
    if not member:
        raise unauthorized("メンバーが存在しません")
    # レート制限（ロック中なら拒否）。
    if int(member.get("authLockedUntil", 0)) > int(_time.time()):
        raise rate_limited()
    if not validate.validate_passcode(passcode) or not auth.verify_passcode(
        passcode, member["passcodeHash"], member["passcodeSalt"]
    ):
        fails = int(member.get("authFailCount", 0)) + 1
        updates = {"authFailCount": fails}
        if fails >= AUTH_FAIL_LIMIT:
            updates["authLockedUntil"] = int(_time.time()) + AUTH_LOCK_SECONDS
            updates["authFailCount"] = 0
        db.update_attributes(room_id, db.sk_member(member_id), updates)
        raise unauthorized("パスコードが違います")
    # 成功: 失敗カウントをリセットし、端末ごとのトークンを追加発行。
    db.update_attributes(room_id, db.sk_member(member_id), {"authFailCount": 0, "authLockedUntil": 0})
    token = _issue_token_item(room_id, member_id)
    return {**public_room(meta, _get_members(room_id)), "session": _session(member, token)}


# ---------- 習慣 ----------
def list_habits(room_id: str) -> list[dict]:
    _get_meta(room_id)
    return [public_habit(h) for h in db.query_prefix(room_id, "HABIT#")]


def create_habit(room_id: str, member_token: str | None, body: dict) -> dict:
    member = _authenticate(room_id, member_token)
    name = (body.get("name") or "").strip()
    htype = body.get("type")
    if not name or htype not in ("check", "number"):
        raise validation_error("習慣名と種類（check/number）は必須です")
    if not validate.validate_habit_target(htype, body.get("target")):
        raise validation_error("数値目標は0より大きい値にしてください")
    if not validate.validate_days_of_week(body.get("daysOfWeek")):
        raise validation_error("実施曜日は 0〜6 の重複なし配列、または毎日（null）にしてください")
    habit_id = auth.generate_id("h")
    item = {
        "PK": db.pk(room_id), "SK": db.sk_habit(member["memberId"], habit_id),
        "habitId": habit_id, "memberId": member["memberId"], "name": name,
        "type": htype, "required": bool(body.get("required", True)),
        "target": int(body["target"]) if htype == "number" else None,
        "daysOfWeek": validate.normalize_days_of_week(body.get("daysOfWeek")),
        "archived": False, "createdAt": iso_utc(),
    }
    db.put_item(item)
    return public_habit(item)


def update_habit(room_id: str, member_token: str | None, habit_id: str, patch: dict) -> dict:
    member = _authenticate(room_id, member_token)
    habit = db.get_item(room_id, db.sk_habit(member["memberId"], habit_id))
    if not habit:
        raise not_found("習慣が存在しません")
    updates = {}
    if "name" in patch and patch["name"].strip():
        updates["name"] = patch["name"].strip()
    if "required" in patch:
        updates["required"] = bool(patch["required"])
    if "archived" in patch:
        updates["archived"] = bool(patch["archived"])
    if "target" in patch and habit["type"] == "number":
        if not validate.validate_habit_target("number", patch["target"]):
            raise validation_error("数値目標は0より大きい値にしてください")
        updates["target"] = int(patch["target"])
    if "daysOfWeek" in patch:
        if not validate.validate_days_of_week(patch["daysOfWeek"]):
            raise validation_error("実施曜日は 0〜6 の重複なし配列、または毎日（null）にしてください")
        updates["daysOfWeek"] = validate.normalize_days_of_week(patch["daysOfWeek"])
    if updates:
        db.update_attributes(room_id, db.sk_habit(member["memberId"], habit_id), updates)
        habit.update(updates)
    return public_habit(habit)


# ---------- 記録（確定ロック）----------
def _assert_not_locked(room_id: str, date: str) -> None:
    result = db.get_item(room_id, db.sk_result(date))
    if result and result.get("locked"):
        raise locked()


def get_entries(room_id: str, date: str) -> dict:
    _get_meta(room_id)
    items = db.query_prefix(room_id, f"ENTRY#{date}#")
    out = {}
    for e in items:
        out[f"{e['memberId']}:{e['habitId']}"] = {
            "memberId": e["memberId"], "habitId": e["habitId"], "date": e["date"],
            "done": bool(e.get("done")), "value": e.get("value"), "note": e.get("note", ""),
        }
    return out


def put_entry(room_id: str, member_token: str | None, habit_id: str, date: str, body: dict) -> dict:
    member = _authenticate(room_id, member_token)
    _assert_not_locked(room_id, date)
    habit = db.get_item(room_id, db.sk_habit(member["memberId"], habit_id))
    if not habit:
        raise not_found("習慣が存在しません")
    item = {
        "PK": db.pk(room_id), "SK": db.sk_entry(date, member["memberId"], habit_id),
        "date": date, "memberId": member["memberId"], "habitId": habit_id,
        "done": bool(body.get("done")),
        "value": int(body["value"]) if body.get("value") is not None else None,
        "note": (body.get("note") or "")[:500], "updatedAt": iso_utc(),
    }
    db.put_item(item)
    return {"ok": True}


# ---------- スキップ ----------
def create_skip(room_id: str, member_token: str | None, body: dict) -> dict:
    member = _authenticate(room_id, member_token)
    date = body.get("date") or jst_date_str()
    reason = (body.get("reason") or "").strip()
    if not reason:
        raise validation_error("スキップには理由が必要です")
    _assert_not_locked(room_id, date)
    month = month_of_date(date)
    skips = db.query_prefix(room_id, "SKIP#")
    used = sum(1 for s in skips if s["memberId"] == member["memberId"] and s.get("month") == month)
    if used >= SKIP_LIMIT_PER_MONTH:
        raise skip_limit_exceeded()
    db.put_item(
        {
            "PK": db.pk(room_id), "SK": db.sk_skip(date, member["memberId"]),
            "date": date, "memberId": member["memberId"], "reason": reason[:200],
            "month": month, "createdAt": iso_utc(),
        }
    )
    return {"date": date, "reason": reason, "remaining": SKIP_LIMIT_PER_MONTH - used - 1}


# ---------- アバター（本人のみ）----------
def update_avatar(room_id: str, member_token: str | None, avatar: dict) -> dict:
    """本人のアバターを設定・変更する。不正形式は明示的に拒否する。"""
    member = _authenticate(room_id, member_token)
    if not validate.validate_avatar(avatar):
        raise validation_error("アバターの形式が不正です")
    clean = validate.sanitize_avatar(avatar)
    db.update_attributes(room_id, db.sk_member(member["memberId"]), {"avatar": clean})
    return {"avatar": clean}


def reset_avatar(room_id: str, member_token: str | None) -> dict:
    """本人のアバターをデフォルト（イニシャル）へリセットする。"""
    member = _authenticate(room_id, member_token)
    db.update_attributes(room_id, db.sk_member(member["memberId"]), {"avatar": None})
    return {"avatar": None}


# ---------- 結果・分析 ----------
def get_results(room_id: str) -> list[dict]:
    _get_meta(room_id)
    items = db.query_prefix(room_id, "RESULT#")
    items.sort(key=lambda r: r["date"], reverse=True)
    return [_public_result(r) for r in items]


def _public_result(r: dict) -> dict:
    return {
        "date": r["date"], "status": r["status"], "streakAfter": int(r.get("streakAfter", 0)),
        "doneMembers": r.get("doneMembers", []),
        "skippedMembers": r.get("skippedMembers", []),
        "incompleteMembers": r.get("incompleteMembers", []),
        "locked": bool(r.get("locked")),
        "discordStatus": r.get("discordStatus"),
    }


def get_analytics(room_id: str) -> dict:
    from datetime import datetime

    results = db.query_prefix(room_id, "RESULT#")
    by_dow = [{"done": 0, "total": 0} for _ in range(7)]
    for r in results:
        dow = datetime.strptime(r["date"], "%Y-%m-%d").weekday()
        by_dow[dow]["total"] += 1
        if r["status"] == "all_done":
            by_dow[dow]["done"] += 1
    return {"results": [_public_result(r) for r in results], "byDow": by_dow}


# ---------- 設定・Webhook（owner のみ）----------
def update_settings(room_id: str, member_token: str | None, settings: dict) -> dict:
    member = _authenticate(room_id, member_token)
    _require_owner(member)
    _get_meta(room_id)
    updates = {}
    for key in ("blurEnabled", "notifyEnabled", "remindEnabled"):
        if key in settings:
            updates[key] = bool(settings[key])
    if "goalDays" in settings:
        if not validate.validate_goal_days(settings["goalDays"]):
            raise validation_error("目標継続日数は 1〜365 の整数、または無期限（null）にしてください")
        updates["goalDays"] = validate.normalize_goal_days(settings["goalDays"])
    if updates:
        db.update_attributes(room_id, "META", updates)
    return get_room(room_id)


def put_webhook(room_id: str, member_token: str | None, url: str) -> dict:
    member = _authenticate(room_id, member_token)
    _require_owner(member)
    _get_meta(room_id)
    if not validate.is_valid_webhook_url(url):
        raise invalid_webhook_url()
    normalized = validate.normalize_webhook_url(url)
    db.update_attributes(room_id, "META", {"webhookUrl": normalized})
    return {"webhookConfigured": True, "webhookTail": validate.mask_webhook_tail(normalized)}


def delete_webhook(room_id: str, member_token: str | None) -> dict:
    member = _authenticate(room_id, member_token)
    _require_owner(member)
    _get_meta(room_id)
    db.update_attributes(room_id, "META", {"webhookUrl": ""})
    return {"webhookConfigured": False, "webhookTail": ""}


def test_webhook(room_id: str, member_token: str | None) -> dict:
    from .embed import build_payload, build_test_embed
    from batch.notify import DiscordSendError, send_discord

    member = _authenticate(room_id, member_token)
    _require_owner(member)
    meta = _get_meta(room_id)
    if not meta.get("webhookUrl"):
        raise validation_error("先に Webhook URL を登録してください")
    payload = build_payload(build_test_embed(public_room(meta, [])))
    try:
        send_discord(meta["webhookUrl"], payload)
        return {"sent": True}
    except DiscordSendError as e:
        raise ApiError(502, "DISCORD_SEND_FAILED", f"Discord 送信に失敗しました: {e.reason}")


# ---------- セッション運用 ----------
def logout_current(room_id: str, member_token: str | None) -> dict:
    member = _authenticate(room_id, member_token)
    token_hash = auth.hash_token(member_token)
    for t in db.query_prefix(room_id, f"TOKEN#{member['memberId']}#"):
        if t.get("tokenHash") == token_hash:
            db.delete_item(room_id, db.sk_token(member["memberId"], t["tokenId"]))
    return {"ok": True}


def logout_all(room_id: str, member_token: str | None) -> dict:
    member = _authenticate(room_id, member_token)
    for t in db.query_prefix(room_id, f"TOKEN#{member['memberId']}#"):
        db.delete_item(room_id, db.sk_token(member["memberId"], t["tokenId"]))
    return {"ok": True}


def change_passcode(room_id: str, member_token: str | None, body: dict) -> dict:
    member = _authenticate(room_id, member_token)
    current = body.get("current")
    nxt = body.get("next")
    if not validate.validate_passcode(nxt):
        raise validation_error("新しいパスコードは4桁の数字です")
    if not auth.verify_passcode(current or "", member["passcodeHash"], member["passcodeSalt"]):
        raise unauthorized("現在のパスコードが違います")
    pass_hash, salt = auth.hash_passcode(nxt)
    db.update_attributes(
        room_id, db.sk_member(member["memberId"]),
        {"passcodeHash": pass_hash, "passcodeSalt": salt,
         "passcodeVersion": int(member.get("passcodeVersion", 1)) + 1},
    )
    # 現端末以外のトークンを失効。
    cur_hash = auth.hash_token(member_token)
    for t in db.query_prefix(room_id, f"TOKEN#{member['memberId']}#"):
        if t.get("tokenHash") != cur_hash:
            db.delete_item(room_id, db.sk_token(member["memberId"], t["tokenId"]))
    return {"ok": True}


def reset_passcode(room_id: str, member_token: str | None, target_member_id: str) -> dict:
    import secrets as _secrets

    member = _authenticate(room_id, member_token)
    _require_owner(member)
    target = db.get_item(room_id, db.sk_member(target_member_id))
    if not target:
        raise not_found("メンバーが存在しません")
    temp = f"{_secrets.randbelow(9000) + 1000}"
    pass_hash, salt = auth.hash_passcode(temp)
    db.update_attributes(
        room_id, db.sk_member(target_member_id),
        {"passcodeHash": pass_hash, "passcodeSalt": salt,
         "passcodeVersion": int(target.get("passcodeVersion", 1)) + 1,
         "authFailCount": 0, "authLockedUntil": 0},
    )
    for t in db.query_prefix(room_id, f"TOKEN#{target_member_id}#"):
        db.delete_item(room_id, db.sk_token(target_member_id, t["tokenId"]))
    return {"memberId": target_member_id, "tempPasscode": temp}


# ---------- リアクション / つつく ----------
def _member_missing_required_count(room_id: str, target_member_id: str, date: str) -> int:
    """対象メンバーの、その日に未達の必須習慣数を返す（曜日フィルタ適用）。"""
    from .validate import habit_applies_on

    habits = [
        h for h in db.query_prefix(room_id, "HABIT#")
        if h["memberId"] == target_member_id and h.get("required") and not h.get("archived")
        and habit_applies_on(h, date)
    ]
    entries = db.query_prefix(room_id, f"ENTRY#{date}#")
    emap = {f"{e['memberId']}:{e['habitId']}": e for e in entries}
    missing = 0
    for h in habits:
        e = emap.get(f"{target_member_id}:{h['habitId']}", {})
        if h["type"] == "number":
            try:
                ok = float(e.get("value") or 0) >= float(h.get("target") or 0)
            except (TypeError, ValueError):
                ok = False
        else:
            ok = bool(e.get("done"))
        if not ok:
            missing += 1
    return missing


def get_reactions(room_id: str, date: str) -> dict:
    """当日の全リアクションを対象メンバー別・絵文字別に集計して返す（閲覧可）。

    返り値: { targetMemberId: { emoji: [fromMemberId, ...] } }
    """
    _get_meta(room_id)
    out: dict = {}
    for item in db.query_prefix(room_id, db.sk_reaction_prefix(date)):
        # SK = REACTION#<date>#<target>#<from>#<emoji>
        parts = item["SK"].split("#")
        if len(parts) < 5:
            continue
        target, frm, emoji = parts[2], parts[3], parts[4]
        out.setdefault(target, {}).setdefault(emoji, []).append(frm)
    return out


def toggle_reaction(room_id: str, member_token: str | None, date: str, body: dict) -> dict:
    """自分のリアクションをトグルする（押す／取り消す）。確定ロック後も可。"""
    member = _authenticate(room_id, member_token)
    target_member_id = body.get("targetMemberId")
    emoji = body.get("emoji")
    if not validate.is_valid_reaction_emoji(emoji):
        raise validation_error("使用できない絵文字です")
    if not target_member_id or not db.get_item(room_id, db.sk_member(target_member_id)):
        raise not_found("対象メンバーが存在しません")

    sk = db.sk_reaction(date, target_member_id, member["memberId"], emoji)
    existing = db.get_item(room_id, sk)
    if existing:
        db.delete_item(room_id, sk)
        active = False
    else:
        db.put_item({
            "PK": db.pk(room_id), "SK": sk,
            "date": date, "targetMemberId": target_member_id,
            "fromMemberId": member["memberId"], "emoji": emoji, "createdAt": iso_utc(),
        })
        active = True
    return {"active": active, "reactions": get_reactions(room_id, date)}


def poke_member(room_id: str, member_token: str | None, body: dict) -> dict:
    """未達の他メンバーをつつく（Discord へ催促 Embed を送信）。1日1回制限。"""
    from .embed import build_payload, build_poke_embed
    from batch.notify import DiscordSendError, send_discord

    member = _authenticate(room_id, member_token)
    target_member_id = body.get("targetMemberId")
    date = body.get("date") or jst_date_str()

    # 自分自身は不可。
    if target_member_id == member["memberId"]:
        raise validation_error("自分自身はつつけません")
    target = db.get_item(room_id, db.sk_member(target_member_id))
    if not target:
        raise not_found("対象メンバーが存在しません")

    # 確定ロック後は不可。
    result = db.get_item(room_id, db.sk_result(date))
    if result and result.get("locked"):
        raise locked()

    # 達成済み（未達0件）は不可。
    missing = _member_missing_required_count(room_id, target_member_id, date)
    if missing <= 0:
        raise ApiError(409, "ALREADY_DONE", "相手はすでに達成済みです")

    # Webhook 未設定は案内。
    meta = _get_meta(room_id)
    if not meta.get("webhookUrl"):
        raise ApiError(400, "WEBHOOK_NOT_CONFIGURED", "Webhook未設定のため送信できません")

    # 1日1回制限（同一送信者→同一相手）。条件付き put で重複を弾く。
    poke_sk = db.sk_poke(date, member["memberId"], target_member_id)
    created = db.put_item_if_absent({
        "PK": db.pk(room_id), "SK": poke_sk,
        "date": date, "fromMemberId": member["memberId"],
        "targetMemberId": target_member_id, "createdAt": iso_utc(),
    })
    if not created:
        raise ApiError(429, "POKE_LIMIT", "今日はこの相手を既につつきました")

    # Discord 送信。
    room_pub = public_room(meta, _get_members(room_id))
    payload = build_payload(build_poke_embed(
        room_pub, member["displayName"], target["displayName"], date,
        seconds_until_jst_midnight(), missing,
    ))
    try:
        send_discord(meta["webhookUrl"], payload)
        return {"poked": True, "sent": True}
    except DiscordSendError as e:
        # 送信失敗でも「つつき済み」は維持（連打防止）。状態を記録。
        db.update_attributes(room_id, poke_sk, {"sendError": e.reason[:200]})
        raise ApiError(502, "DISCORD_SEND_FAILED", f"Discord 送信に失敗しました: {e.reason}")


def list_pokes(room_id: str, member_token: str | None, date: str) -> dict:
    """自分が当日つついた相手の一覧（ボタンの「つつき済み」表示用）。"""
    member = _authenticate(room_id, member_token)
    targets = []
    for p in db.query_prefix(room_id, f"POKE#{date}#{member['memberId']}#"):
        targets.append(p["targetMemberId"])
    return {"pokedTargets": targets}
