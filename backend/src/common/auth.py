"""認証・トークン・ハッシュ化のユーティリティ（標準ライブラリのみ）。

秘匿方針（要件: 平文を保存しない）:
- パスコード: ソルト付き PBKDF2-HMAC-SHA256 で ``passcodeHash`` を保存。
- メンバートークン: 乱数トークン本体は保存せず、``SHA-256`` した ``tokenHash`` を保存。
- 招待トークン・メンバートークンは ``secrets`` による暗号学的乱数で生成。
"""

from __future__ import annotations

import hashlib
import hmac
import secrets

# PBKDF2 のパラメータ。反復回数は Lambda(arm64/128-256MB) でも
# 許容できる範囲で十分な強度を確保する。
_PBKDF2_ALGO = "sha256"
_PBKDF2_ITERATIONS = 100_000
_SALT_BYTES = 16


# ---------- トークン生成 ----------
def generate_invite_token() -> str:
    """推測困難な招待トークン（128bit 以上相当）。"""
    return "t_" + secrets.token_urlsafe(24)


def generate_member_token() -> str:
    """メンバートークン本体（256bit 相当）。クライアントにのみ返す。"""
    return "mt_" + secrets.token_urlsafe(32)


def generate_id(prefix: str) -> str:
    """各種エンティティ ID（room/member/habit など）。"""
    return f"{prefix}_" + secrets.token_hex(10)


# ---------- トークンのハッシュ化 ----------
def hash_token(token: str) -> str:
    """メンバートークンを SHA-256 でハッシュ化（保存用）。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def verify_token(token: str, token_hash: str) -> bool:
    """トークンとハッシュを定数時間で比較する。"""
    return hmac.compare_digest(hash_token(token), token_hash)


# ---------- パスコードのハッシュ化 ----------
def hash_passcode(passcode: str, salt: str | None = None) -> tuple[str, str]:
    """パスコードをソルト付き PBKDF2 でハッシュ化し ``(hash_hex, salt_hex)`` を返す。"""
    salt_bytes = bytes.fromhex(salt) if salt else secrets.token_bytes(_SALT_BYTES)
    dk = hashlib.pbkdf2_hmac(
        _PBKDF2_ALGO, passcode.encode("utf-8"), salt_bytes, _PBKDF2_ITERATIONS
    )
    return dk.hex(), salt_bytes.hex()


def verify_passcode(passcode: str, passcode_hash: str, salt_hex: str) -> bool:
    """パスコードがハッシュに一致するか定数時間で検証する。"""
    calc, _ = hash_passcode(passcode, salt_hex)
    return hmac.compare_digest(calc, passcode_hash)
