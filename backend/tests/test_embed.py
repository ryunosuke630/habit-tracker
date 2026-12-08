"""embed.py のテスト（共通ケースJSONで色・Discord制限順守を検証）。"""

import json
import os
import re

from common import embed
from conftest import SHARED_TESTCASES


def _load():
    path = os.path.join(SHARED_TESTCASES, "embed_cases.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _expand(obj):
    """テストケース内の "<文字>_REPEAT_<n>" を実際の長い文字列へ展開する。"""
    if isinstance(obj, str):
        m = re.fullmatch(r"(.+)_REPEAT_(\d+)", obj)
        if m:
            return m.group(1) * int(m.group(2))
        return obj
    if isinstance(obj, list):
        return [_expand(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _expand(v) for k, v in obj.items()}
    return obj


def _build(builder, inp):
    if builder == "all_done":
        return embed.build_all_done_embed(inp["room"], inp["result"])
    if builder == "incomplete":
        return embed.build_incomplete_embed(inp["room"], inp["result"])
    if builder == "reminder":
        return embed.build_reminder_embed(
            inp["room"], inp["date"], inp["incompleteMembers"]
        )
    raise ValueError(f"unknown builder: {builder}")


def _assert_limits(e, limits):
    assert len(e.get("title", "")) <= limits["title"]
    assert len(e.get("description", "")) <= limits["description"]
    assert len(e.get("fields", [])) <= limits["fieldsCount"]
    for field in e.get("fields", []):
        assert len(field["name"]) <= limits["fieldName"]
        assert len(field["value"]) <= limits["fieldValue"]
    assert embed._embed_text_length(e) <= limits["embedTotal"]


def test_embed_shared_cases():
    data = _load()
    limits = data["limits"]
    for case in data["cases"]:
        inp = _expand(case["input"])
        e = _build(case["builder"], inp)
        exp = case["expect"]
        name = case["name"]

        if "color" in exp:
            assert e["color"] == exp["color"], name
        if "titleContains" in exp:
            assert exp["titleContains"] in e["title"], name
        if "anyTextContains" in exp:
            blob = json.dumps(e, ensure_ascii=False)
            for needle in exp["anyTextContains"]:
                assert needle in blob, f"{name}: '{needle}' not found"
        if exp.get("respectsLimits"):
            _assert_limits(e, limits)


def test_color_constants():
    assert embed.COLOR_ALL_DONE == 0x22C55E == 2278750
    assert embed.COLOR_INCOMPLETE == 0xEF4444 == 15680580
    assert embed.COLOR_REMINDER == 0xF59E0B == 16096779


def test_truncate():
    assert embed.truncate("abcdef", 4) == "abc…"
    assert embed.truncate("abc", 10) == "abc"


def test_payload_shape():
    e = embed.build_test_embed({"name": "テスト部", "inviteToken": "t"})
    payload = embed.build_payload(e)
    assert "embeds" in payload and len(payload["embeds"]) == 1
