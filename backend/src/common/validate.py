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

# ---------- アバター（メンバーアイコン）----------
# プリセット背景色キー（パステル/クリーン）。任意の色文字列は受け付けない。
AVATAR_COLORS = ("sky", "mint", "lavender", "orange", "pink", "slate")

# プリセット絵文字。これ以外の絵文字・文字列は拒否する。
AVATAR_EMOJIS = ("🔥", "💪", "📚", "🏃", "💧", "🎧", "🎮", "☕", "🌱", "⭐", "🎯", "🧘")

# 画像 Data URL の上限（DynamoDB 無料枠を圧迫しないサイズ）。
AVATAR_IMAGE_MAX_LEN = 40000

# 許可する画像 Data URL のプレフィックス（JPEG / WebP のみ。SVG・任意URLは拒否）。
_AVATAR_IMAGE_PREFIXES = ("data:image/jpeg;base64,", "data:image/webp;base64,")

# base64 本体に使える文字の検証用。
_BASE64_RE = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")


def is_valid_avatar_image(data_url) -> bool:
    """画像アバターの Data URL が安全・妥当か検証する。

    - プレフィックスが JPEG/WebP の base64 のみ（SVG・http(s)・任意 URL は拒否）。
    - 長さが上限以内。
    - base64 本体が base64 文字種のみ。
    """
    if not data_url or not isinstance(data_url, str):
        return False
    if len(data_url) > AVATAR_IMAGE_MAX_LEN:
        return False
    for prefix in _AVATAR_IMAGE_PREFIXES:
        if data_url.startswith(prefix):
            body = data_url[len(prefix):]
            return bool(body) and bool(_BASE64_RE.match(body))
    return False


def validate_avatar(avatar) -> bool:
    """アバター設定オブジェクト全体を検証する（type ごとに必要項目を確認）。

    None（未設定＝デフォルト）は許可する。
    """
    if avatar is None:
        return True
    if not isinstance(avatar, dict):
        return False
    atype = avatar.get("type")
    if atype == "initial":
        return avatar.get("color") in AVATAR_COLORS
    if atype == "emoji":
        return avatar.get("color") in AVATAR_COLORS and avatar.get("emoji") in AVATAR_EMOJIS
    if atype == "image":
        return is_valid_avatar_image(avatar.get("image"))
    return False


def sanitize_avatar(avatar):
    """検証済みアバターから、保存して良い項目のみを取り出す（余計なキーを除去）。

    検証を通らない場合は None（デフォルト扱い）を返す。
    """
    if not validate_avatar(avatar) or avatar is None:
        return None
    atype = avatar["type"]
    if atype == "initial":
        return {"type": "initial", "color": avatar["color"]}
    if atype == "emoji":
        return {"type": "emoji", "color": avatar["color"], "emoji": avatar["emoji"]}
    if atype == "image":
        return {"type": "image", "image": avatar["image"]}
    return None


# ---------- 目標継続日数（goalDays）----------
GOAL_DAYS_MIN = 1
GOAL_DAYS_MAX = 365


def validate_goal_days(value) -> bool:
    """目標継続日数が妥当か検証する。

    許可: None（無期限）、または 1〜365 の整数。
    拒否: 0 以下 / 小数 / 文字列 / 366 以上 / bool。
    """
    if value is None:
        return True
    # bool は int のサブクラスだが目標日数としては不正。
    if isinstance(value, bool):
        return False
    if not isinstance(value, int):
        return False
    return GOAL_DAYS_MIN <= value <= GOAL_DAYS_MAX


def normalize_goal_days(value):
    """検証済みの goalDays を保存用に正規化する（None か int）。"""
    return None if value is None else int(value)


# ---------- 習慣の実施曜日（daysOfWeek）----------
# 0=日曜 〜 6=土曜。None/省略は「毎日」。
def validate_days_of_week(value) -> bool:
    """実施曜日の配列が妥当か検証する。

    許可: None（毎日）、または 0〜6 の整数からなる重複なしの非空配列。
    拒否: 空配列 / 範囲外 / 重複 / 小数 / 文字列 / bool を含む。
    """
    if value is None:
        return True
    if not isinstance(value, list) or len(value) == 0:
        return False
    seen = set()
    for d in value:
        if isinstance(d, bool) or not isinstance(d, int):
            return False
        if d < 0 or d > 6:
            return False
        if d in seen:
            return False
        seen.add(d)
    return True


def normalize_days_of_week(value):
    """検証済みの daysOfWeek を保存用に正規化（None か、昇順整数配列）。"""
    if value is None:
        return None
    return sorted(int(d) for d in value)


def day_index_of(date_str: str) -> int:
    """``YYYY-MM-DD`` の曜日を 0=日曜 … 6=土曜 で返す（daysOfWeek 判定用）。"""
    y, m, d = (int(x) for x in date_str.split("-"))
    # ツェラーの公式に依らず、Python の date.weekday()（月=0..日=6）から変換。
    from datetime import date as _date

    monday0 = _date(y, m, d).weekday()  # 月=0 … 日=6
    return (monday0 + 1) % 7  # 日=0 … 土=6


def habit_applies_on(habit: dict, date_str: str) -> bool:
    """習慣がその日付に「対象」か（daysOfWeek 未指定なら常に対象）。"""
    dow = habit.get("daysOfWeek")
    if dow is None:
        return True
    return day_index_of(date_str) in dow


# ---------- リアクション絵文字 ----------
# ワンタップリアクションで使える絵文字（これ以外は拒否）。
REACTION_EMOJIS = ("🔥", "👏", "✨", "💪")


def is_valid_reaction_emoji(emoji) -> bool:
    """リアクション絵文字がプリセットに含まれるか。"""
    return emoji in REACTION_EMOJIS
