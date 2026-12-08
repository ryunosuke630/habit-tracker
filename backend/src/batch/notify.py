"""Discord Webhook への送信（Python 標準ライブラリ ``urllib`` のみ）。

セキュリティ要件:
- リダイレクトの自動追従を無効化（3xx はエラー化）。想定外ホストへの誘導を防ぐ。
- タイムアウトを必ず指定する。
- 送信失敗（4xx/5xx/タイムアウト/リダイレクト）は例外として呼び出し側へ返し、
  呼び出し側（確定バッチ）が他ルームの処理を止めずに継続できるようにする。
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

# 送信タイムアウト（秒）。
DISCORD_TIMEOUT_SECONDS = 5

# Discord（Cloudflare）は urllib 既定の User-Agent（python-urllib/x.y）を
# ブロックして 403 を返すことがあるため、明示的な User-Agent を付与する。
# Discord の推奨フォーマット: "DiscordBot (<URL>, <version>)"。
USER_AGENT = "DiscordBot (https://ryunosuke630.github.io/habit-tracker/, 1.0)"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """3xx リダイレクトを一切追従せず例外化するハンドラ。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401,N802
        raise urllib.error.HTTPError(
            req.full_url, code, f"redirect blocked: {msg}", headers, fp
        )


# リダイレクト無効の opener を 1 度だけ構築して使い回す。
_OPENER = urllib.request.build_opener(_NoRedirect)


class DiscordSendError(Exception):
    """Discord 送信失敗（ステータスや理由を保持）。"""

    def __init__(self, reason: str, status: int | None = None):
        super().__init__(reason)
        self.reason = reason
        self.status = status


def send_discord(webhook_url: str, payload: dict) -> None:
    """Embed ペイロードを Discord Webhook へ送信する。

    成功時は None を返し、失敗時は ``DiscordSendError`` を送出する。
    """
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        webhook_url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            # Cloudflare の UA ブロック（403）を回避するため明示指定。
            "User-Agent": USER_AGENT,
        },
    )
    try:
        with _OPENER.open(req, timeout=DISCORD_TIMEOUT_SECONDS) as resp:
            status = getattr(resp, "status", resp.getcode())
            # Discord は成功時 204 を返す。2xx を成功とみなす。
            if not (200 <= status < 300):
                raise DiscordSendError(f"unexpected status {status}", status)
    except urllib.error.HTTPError as e:
        # 4xx/5xx/リダイレクトブロックはここに来る。
        # 原因切り分けのため、Discord から返ったレスポンス本文もログに出す。
        body = ""
        try:
            raw = e.read()
            if raw:
                body = raw.decode("utf-8", errors="replace")[:1000]
        except Exception:
            body = "(本文の読み取りに失敗)"
        print(f"[ERROR] Discord send failed: HTTP {e.code} {e.reason} body={body}")
        reason = f"HTTP {e.code}: {e.reason}"
        if body:
            reason += f" / {body}"
        raise DiscordSendError(reason, e.code) from e
    except urllib.error.URLError as e:
        # タイムアウト・名前解決失敗・接続不可など。
        raise DiscordSendError(f"URLError: {e.reason}") from e
    except TimeoutError as e:  # socket タイムアウト
        raise DiscordSendError("timeout") from e
