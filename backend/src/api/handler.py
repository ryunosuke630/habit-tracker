"""API Gateway HTTP API のルーター（単一 Lambda）。

パスとメソッドで service.py の各ユースケースに振り分ける。
認証が必要な操作はヘッダ ``X-Member-Token`` を service へ渡す。
"""

from __future__ import annotations

import json
import re

from common import service
from common.responses import ApiError, error_response, json_response, CORS_HEADERS

# パスパターン（API Gateway のルートに対応）。
ROUTES = [
    ("POST", r"^/rooms$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)$"),
    ("GET", r"^/rooms/by-token/(?P<token>[^/]+)$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/members$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/auth$"),
    ("DELETE", r"^/rooms/(?P<roomId>[^/]+)/sessions/current$"),
    ("DELETE", r"^/rooms/(?P<roomId>[^/]+)/sessions$"),
    ("PATCH", r"^/rooms/(?P<roomId>[^/]+)/members/me/passcode$"),
    ("PATCH", r"^/rooms/(?P<roomId>[^/]+)/members/me/avatar$"),
    ("DELETE", r"^/rooms/(?P<roomId>[^/]+)/members/me/avatar$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/members/(?P<memberId>[^/]+)/passcode/reset$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)/habits$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/habits$"),
    ("PATCH", r"^/rooms/(?P<roomId>[^/]+)/habits/(?P<habitId>[^/]+)$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)/entries$"),
    ("PUT", r"^/rooms/(?P<roomId>[^/]+)/entries/(?P<habitId>[^/]+)$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/skips$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)/reactions$"),
    ("PUT", r"^/rooms/(?P<roomId>[^/]+)/reactions$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/pokes$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)/pokes$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)/results$"),
    ("GET", r"^/rooms/(?P<roomId>[^/]+)/analytics$"),
    ("PATCH", r"^/rooms/(?P<roomId>[^/]+)/settings$"),
    ("PUT", r"^/rooms/(?P<roomId>[^/]+)/webhook$"),
    ("DELETE", r"^/rooms/(?P<roomId>[^/]+)/webhook$"),
    ("POST", r"^/rooms/(?P<roomId>[^/]+)/webhook/test$"),
]


def _extract(event: dict):
    """HTTP API v2 / v1 の両形式からメソッド・パス・クエリ・ボディ・ヘッダを取り出す。"""
    method = (
        event.get("requestContext", {}).get("http", {}).get("method")
        or event.get("httpMethod")
    )
    path = (
        event.get("rawPath")
        or event.get("requestContext", {}).get("http", {}).get("path")
        or event.get("path")
    )
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    qs = event.get("queryStringParameters") or {}
    raw_body = event.get("body") or "{}"
    try:
        body = json.loads(raw_body) if raw_body else {}
    except json.JSONDecodeError:
        body = {}
    return method, path, headers, qs, body


def _dispatch(method, path, headers, qs, body):
    token = headers.get("x-member-token")
    date = qs.get("date")

    def match(m, pattern):
        if method != m:
            return None
        return re.match(pattern, path)

    # ルーム
    if method == "POST" and re.match(r"^/rooms$", path):
        return 201, service.create_room(body)
    if (mm := match("GET", r"^/rooms/by-token/(?P<token>[^/]+)$")):
        return 200, service.get_room_by_token(mm.group("token"))
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)$")):
        return 200, service.get_room(mm.group("roomId"))

    # 参加・認証
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/members$")):
        return 201, service.join_room(mm.group("roomId"), body)
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/auth$")):
        return 200, service.auth_member(mm.group("roomId"), body)

    # セッション運用
    if (mm := match("DELETE", r"^/rooms/(?P<roomId>[^/]+)/sessions/current$")):
        return 200, service.logout_current(mm.group("roomId"), token)
    if (mm := match("DELETE", r"^/rooms/(?P<roomId>[^/]+)/sessions$")):
        return 200, service.logout_all(mm.group("roomId"), token)
    if (mm := match("PATCH", r"^/rooms/(?P<roomId>[^/]+)/members/me/passcode$")):
        return 200, service.change_passcode(mm.group("roomId"), token, body)
    if (mm := match("PATCH", r"^/rooms/(?P<roomId>[^/]+)/members/me/avatar$")):
        return 200, service.update_avatar(mm.group("roomId"), token, body.get("avatar"))
    if (mm := match("DELETE", r"^/rooms/(?P<roomId>[^/]+)/members/me/avatar$")):
        return 200, service.reset_avatar(mm.group("roomId"), token)
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/members/(?P<memberId>[^/]+)/passcode/reset$")):
        return 200, service.reset_passcode(mm.group("roomId"), token, mm.group("memberId"))

    # 習慣
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)/habits$")):
        return 200, service.list_habits(mm.group("roomId"))
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/habits$")):
        return 201, service.create_habit(mm.group("roomId"), token, body)
    if (mm := match("PATCH", r"^/rooms/(?P<roomId>[^/]+)/habits/(?P<habitId>[^/]+)$")):
        return 200, service.update_habit(mm.group("roomId"), token, mm.group("habitId"), body)

    # 記録
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)/entries$")):
        return 200, service.get_entries(mm.group("roomId"), date)
    if (mm := match("PUT", r"^/rooms/(?P<roomId>[^/]+)/entries/(?P<habitId>[^/]+)$")):
        return 200, service.put_entry(mm.group("roomId"), token, mm.group("habitId"), date, body)

    # スキップ
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/skips$")):
        return 201, service.create_skip(mm.group("roomId"), token, body)

    # リアクション / つつく
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)/reactions$")):
        return 200, service.get_reactions(mm.group("roomId"), date)
    if (mm := match("PUT", r"^/rooms/(?P<roomId>[^/]+)/reactions$")):
        return 200, service.toggle_reaction(mm.group("roomId"), token, date, body)
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/pokes$")):
        return 200, service.poke_member(mm.group("roomId"), token, body)
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)/pokes$")):
        return 200, service.list_pokes(mm.group("roomId"), token, date)

    # 結果・分析
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)/results$")):
        return 200, service.get_results(mm.group("roomId"))
    if (mm := match("GET", r"^/rooms/(?P<roomId>[^/]+)/analytics$")):
        return 200, service.get_analytics(mm.group("roomId"))

    # 設定・Webhook
    if (mm := match("PATCH", r"^/rooms/(?P<roomId>[^/]+)/settings$")):
        return 200, service.update_settings(mm.group("roomId"), token, body)
    if (mm := match("POST", r"^/rooms/(?P<roomId>[^/]+)/webhook/test$")):
        return 200, service.test_webhook(mm.group("roomId"), token)
    if (mm := match("PUT", r"^/rooms/(?P<roomId>[^/]+)/webhook$")):
        return 200, service.put_webhook(mm.group("roomId"), token, body.get("webhookUrl", ""))
    if (mm := match("DELETE", r"^/rooms/(?P<roomId>[^/]+)/webhook$")):
        return 200, service.delete_webhook(mm.group("roomId"), token)

    raise ApiError(404, "NOT_FOUND", "ルートが見つかりません")


def lambda_handler(event, context=None):
    method, path, headers, qs, body = _extract(event)

    # CORS プリフライト。
    if method == "OPTIONS":
        return {"statusCode": 204, "headers": CORS_HEADERS, "body": ""}

    try:
        status, result = _dispatch(method, path, headers, qs, body)
        return json_response(status, result)
    except ApiError as e:
        return error_response(e)
    except Exception as e:  # 想定外は 500（詳細はログのみ）
        print(f"[ERROR] {type(e).__name__}: {e}")
        return error_response(ApiError(500, "INTERNAL", "サーバ内部エラー"))
