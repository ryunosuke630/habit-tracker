"""notify.py のテスト（リダイレクト無効・タイムアウト・エラー継続）。

実ネットワークに出ないよう、_OPENER.open をモックに差し替える。
"""

import urllib.error

import pytest

from batch import notify


class _FakeResp:
    def __init__(self, status):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def getcode(self):
        return self.status


def test_send_success(monkeypatch):
    calls = {}

    def fake_open(req, timeout=None):
        calls["timeout"] = timeout
        calls["url"] = req.full_url
        calls["req"] = req
        return _FakeResp(204)

    monkeypatch.setattr(notify._OPENER, "open", fake_open)
    notify.send_discord("https://discord.com/api/webhooks/1/abc", {"embeds": []})
    # タイムアウトが必ず指定されていること。
    assert calls["timeout"] == notify.DISCORD_TIMEOUT_SECONDS


def test_user_agent_header_is_set(monkeypatch):
    """Cloudflare の UA ブロック回避のため User-Agent が付与されること。"""
    captured = {}

    def fake_open(req, timeout=None):
        # urllib は User-Agent をキー "User-agent" で保持する。
        captured["ua"] = req.get_header("User-agent")
        captured["ct"] = req.get_header("Content-type")
        return _FakeResp(204)

    monkeypatch.setattr(notify._OPENER, "open", fake_open)
    notify.send_discord("https://discord.com/api/webhooks/1/abc", {"embeds": []})
    assert captured["ua"] == notify.USER_AGENT
    assert captured["ua"].startswith("DiscordBot (")
    assert captured["ct"] == "application/json"


def test_http_error_body_included_in_reason(monkeypatch):
    """403 等でレスポンス本文が reason に含まれ、原因切り分けに使えること。"""
    class _ErrResp(urllib.error.HTTPError):
        def __init__(self):
            super().__init__("https://discord.com/x", 403, "Forbidden", {}, None)

        def read(self):
            return b'{"message":"blocked by cloudflare"}'

    def fake_open(req, timeout=None):
        raise _ErrResp()

    monkeypatch.setattr(notify._OPENER, "open", fake_open)
    with pytest.raises(notify.DiscordSendError) as ei:
        notify.send_discord("https://discord.com/api/webhooks/1/abc", {})
    assert ei.value.status == 403
    assert "blocked by cloudflare" in ei.value.reason


def test_send_http_error_raises(monkeypatch):
    def fake_open(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 400, "Bad Request", {}, None)

    monkeypatch.setattr(notify._OPENER, "open", fake_open)
    with pytest.raises(notify.DiscordSendError) as ei:
        notify.send_discord("https://discord.com/api/webhooks/1/abc", {})
    assert ei.value.status == 400


def test_send_timeout_raises(monkeypatch):
    def fake_open(req, timeout=None):
        raise TimeoutError()

    monkeypatch.setattr(notify._OPENER, "open", fake_open)
    with pytest.raises(notify.DiscordSendError):
        notify.send_discord("https://discord.com/api/webhooks/1/abc", {})


def test_redirect_handler_blocks():
    # _NoRedirect.redirect_request は必ず HTTPError を送出する（追従しない）。
    handler = notify._NoRedirect()
    with pytest.raises(urllib.error.HTTPError):
        handler.redirect_request(
            _FakeReq("https://discord.com/x"), None, 302, "Found", {}, "https://evil.example/"
        )


class _FakeReq:
    def __init__(self, url):
        self.full_url = url
