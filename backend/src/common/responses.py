"""API Gateway HTTP API 向けの共通レスポンス整形とアプリ例外。

ハンドラ内では ``ApiError`` を送出し、ルーターが ``error_response`` で
統一フォーマット ``{"error": {"code", "message"}}`` に変換する。
"""

from __future__ import annotations

import json
from typing import Any

# CORS: GitHub Pages 等の静的ホスティングからの呼び出しを許可する。
# 本番では Origin を絞ることを推奨（環境変数で上書き可能）。
CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,X-Member-Token",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
}


class ApiError(Exception):
    """ハンドラから送出するアプリ例外。HTTP ステータスとエラーコードを持つ。"""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


# よく使うエラーのショートカット。
def validation_error(message="入力が不正です"):
    return ApiError(400, "VALIDATION_ERROR", message)


def invalid_webhook_url():
    return ApiError(400, "INVALID_WEBHOOK_URL", "Discord Webhook URL の形式が不正です")


def unauthorized(message="認証が必要です"):
    return ApiError(401, "UNAUTHORIZED", message)


def forbidden(message="権限がありません"):
    return ApiError(403, "FORBIDDEN", message)


def viewer_readonly():
    return ApiError(403, "VIEWER_READONLY", "閲覧モードでは操作できません")


def not_found(message="リソースが存在しません"):
    return ApiError(404, "NOT_FOUND", message)


def locked():
    return ApiError(409, "LOCKED", "この日付は確定済みのため変更できません")


def skip_limit_exceeded():
    return ApiError(409, "SKIP_LIMIT_EXCEEDED", "スキップは月2回までです")


def rate_limited():
    return ApiError(429, "RATE_LIMITED", "試行回数が多すぎます。しばらく待って再試行してください")


def json_response(status: int, body: Any) -> dict:
    """成功レスポンスを API Gateway の形式で返す。"""
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", **CORS_HEADERS},
        "body": json.dumps(body, ensure_ascii=False),
    }


def error_response(err: ApiError) -> dict:
    """ApiError を統一エラー形式で返す。"""
    return {
        "statusCode": err.status,
        "headers": {"Content-Type": "application/json", **CORS_HEADERS},
        "body": json.dumps(
            {"error": {"code": err.code, "message": err.message}}, ensure_ascii=False
        ),
    }
