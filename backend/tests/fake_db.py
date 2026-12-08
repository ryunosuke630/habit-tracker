"""テスト用のインメモリ DynamoDB 代替。

service.py / confirm.py が使う db モジュールの関数を、辞書ベースの実装で
差し替える。boto3 不要で確定ロック・冪等性・認証フローを検証できる。
"""

from __future__ import annotations

import time


class FakeDb:
    """{(PK, SK): item} を保持する単一テーブルのモック。"""

    def __init__(self):
        self.items: dict[tuple, dict] = {}

    # --- キー組み立て（本物の db と同一実装）---
    def pk(self, room_id):
        return f"ROOM#{room_id}"

    def sk_member(self, mid):
        return f"MEMBER#{mid}"

    def sk_token(self, mid, tid):
        return f"TOKEN#{mid}#{tid}"

    def sk_habit(self, mid, hid):
        return f"HABIT#{mid}#{hid}"

    def sk_entry(self, date, mid, hid):
        return f"ENTRY#{date}#{mid}#{hid}"

    def sk_skip(self, date, mid):
        return f"SKIP#{date}#{mid}"

    def sk_result(self, date):
        return f"RESULT#{date}"

    def sk_reaction(self, date, target, frm, emoji):
        return f"REACTION#{date}#{target}#{frm}#{emoji}"

    def sk_reaction_prefix(self, date):
        return f"REACTION#{date}#"

    def sk_poke(self, date, frm, target):
        return f"POKE#{date}#{frm}#{target}"

    # --- 操作 ---
    def put_item(self, item):
        self.items[(item["PK"], item["SK"])] = dict(item)

    def put_item_if_absent(self, item, sk_attr="SK"):
        key = (item["PK"], item["SK"])
        if key in self.items:
            return False
        self.items[key] = dict(item)
        return True

    def get_item(self, room_id, sk):
        return self.items.get((self.pk(room_id), sk))

    def query_prefix(self, room_id, sk_prefix):
        p = self.pk(room_id)
        return [
            dict(v) for (k_pk, k_sk), v in self.items.items()
            if k_pk == p and k_sk.startswith(sk_prefix)
        ]

    def delete_item(self, room_id, sk):
        self.items.pop((self.pk(room_id), sk), None)

    def update_attributes(self, room_id, sk, updates, condition=None):
        key = (self.pk(room_id), sk)
        item = self.items.get(key)
        if item is None:
            item = {"PK": self.pk(room_id), "SK": sk}
            self.items[key] = item
        # 簡易条件: attribute_not_exists(<attr>) のみサポート。
        if condition and condition.startswith("attribute_not_exists("):
            attr = condition[len("attribute_not_exists("):-1]
            if item.get(attr) is not None:
                raise ConditionalCheckFailed(attr)
        item.update(updates)

    def find_room_by_invite_token(self, invite_token):
        for (k_pk, k_sk), v in self.items.items():
            if k_sk == "META" and v.get("inviteToken") == invite_token:
                return dict(v)
        return None

    def list_active_rooms(self):
        return [dict(v) for (k_pk, k_sk), v in self.items.items() if k_sk == "META"]

    def ttl_from_now(self, days):
        return int(time.time()) + days * 86400


class ConditionalCheckFailed(Exception):
    pass


def install(monkeypatch, *modules):
    """FakeDb を生成し、指定モジュールの ``db`` 参照を差し替える。"""
    fake = FakeDb()
    for mod in modules:
        monkeypatch.setattr(mod, "db", fake)
    return fake
