"""入力バリデーション。主に Discord Webhook URL の厳密検証と末尾マスク生成。

Webhook URL は ``https://discord.com/api/webhooks/<id>/<token>`` または
``https://discordapp.com/api/webhooks/<id>/<token>`` の形式のみを許可する。
"""

from __future__ import annotations

import re

# 許可するホストは厳密一致（部分一致・サブドメイン偽装を防ぐ）。
_ALLOWED_HOSTS = ("discord.com", "discordapp.com")

# https://<host>/api/webhooks/<数値ID>/<トークン>
# ID は数値のみ、トークンは base64url 的な文字（英数・ _ ・ - ）を1文字以上。
_WEBHOOK_RE = re.compile(
    r"^https://(?P<host>discord\.com|discordapp\.com)/api/webhooks/"
    r"(?P<id>\d+)/(?P<token>[A-Za-z0-9_-]+)$"
)


def is_valid_webhook_url(url: str | None) -> bool:
    """Discord Webhook URL として正しい形式なら True。前後空白はトリムして判定。"""
    if not url or not isinstance(url, str):
        return False
    candidate = url.strip()
    match = _WEBHOOK_RE.match(candidate)
    if not match:
        return False
    # 念のためホストを明示チェック（正規表現と二重化して意図を明確にする）。
    return match.group("host") in _ALLOWED_HOSTS


def normalize_webhook_url(url: str) -> str:
    """保存用に前後空白を除去した URL を返す（事前に検証していること前提）。"""
    return url.strip()


def mask_webhook_tail(url: str | None) -> str:
    """フロント表示用の末尾マスク文字列（例: ``...****abcd``）を返す。

    URL 全文は返さず、トークン末尾4文字のみ露出する。
    """
    if not url:
        return ""
    token = url.strip().rstrip("/").split("/")[-1]
    tail = token[-4:] if len(token) >= 4 else token
    return f"...****{tail}"


def validate_passcode(passcode: str | None) -> bool:
    """4桁の数字パスコードか検証する。"""
    return bool(passcode) and bool(re.fullmatch(r"\d{4}", passcode))


def validate_habit_target(habit_type: str, target) -> bool:
    """習慣の目標値バリデーション。数値目標型は 0 より大きい値であること。"""
    if habit_type == "number":
        try:
            return float(target) > 0
        except (TypeError, ValueError):
            return False
    # チェック型は target 不要。
    return True
