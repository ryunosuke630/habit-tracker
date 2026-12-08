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
        return _FakeResp(204)

    monkeypatch.setattr(notify._OPENER, "open", fake_open)
    notify.send_discord("https://discord.com/api/webhooks/1/abc", {"embeds": []})
    # タイムアウトが必ず指定されていること。
    assert calls["timeout"] == notify.DISCORD_TIMEOUT_SECONDS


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
