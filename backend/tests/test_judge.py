"""judge.py のテスト（共通ケースJSONで Python/JS の判定一致を担保）。"""

import json
import os

from common import judge
from conftest import SHARED_TESTCASES


def _load_cases():
    path = os.path.join(SHARED_TESTCASES, "judge_cases.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)["cases"]


def _sorted_incomplete(items):
    """比較のため displayName で安定ソートし、missingHabits も揃える。"""
    return sorted(
        ({"displayName": i["displayName"], "missingHabits": list(i["missingHabits"])}
         for i in items),
        key=lambda x: x["displayName"],
    )


def test_judge_shared_cases():
    for case in _load_cases():
        got = judge.judge_room(case["input"])
        exp = case["expected"]
        name = case["name"]

        assert got["status"] == exp["status"], name
        assert got["streakAfter"] == exp["streakAfter"], name
        assert sorted(got["doneMembers"]) == sorted(exp["doneMembers"]), name
        assert (
            sorted(got["skippedMembers"], key=lambda x: x["displayName"])
            == sorted(exp["skippedMembers"], key=lambda x: x["displayName"])
        ), name
        assert (
            _sorted_incomplete(got["incompleteMembers"])
            == _sorted_incomplete(exp["incompleteMembers"])
        ), name
