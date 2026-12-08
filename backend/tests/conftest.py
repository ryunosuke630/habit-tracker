"""pytest 共通設定。backend/src をインポートパスに追加する。"""

import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.join(_HERE, "..", "src")
sys.path.insert(0, os.path.abspath(_SRC))

# 共通テストケース JSON のディレクトリ（shared/testcases）。
SHARED_TESTCASES = os.path.abspath(
    os.path.join(_HERE, "..", "..", "shared", "testcases")
)
