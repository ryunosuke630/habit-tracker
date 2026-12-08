"""validate.py のテスト（単体＋共通ケースJSON）。"""

import json
import os

from common import validate
from conftest import SHARED_TESTCASES


def _load(name):
    with open(os.path.join(SHARED_TESTCASES, name), encoding="utf-8") as f:
        return json.load(f)


def test_webhook_cases_from_shared_json():
    data = _load("validate_cases.json")
    for case in data["validateCases"]:
        result = validate.is_valid_webhook_url(case["url"])
        assert result == case["valid"], f"{case['name']}: {case['url']}"


def test_webhook_mask_from_shared_json():
    data = _load("validate_cases.json")
    for case in data["maskCases"]:
        assert validate.mask_webhook_tail(case["url"]) == case["tail"], case["name"]


def test_passcode_validation():
    assert validate.validate_passcode("1234") is True
    assert validate.validate_passcode("12") is False
    assert validate.validate_passcode("abcd") is False
    assert validate.validate_passcode("12345") is False
    assert validate.validate_passcode(None) is False


def test_habit_target_validation():
    assert validate.validate_habit_target("check", None) is True
    assert validate.validate_habit_target("number", 10) is True
    assert validate.validate_habit_target("number", 0) is False
    assert validate.validate_habit_target("number", -5) is False
    assert validate.validate_habit_target("number", "x") is False
