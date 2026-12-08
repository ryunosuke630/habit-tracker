"""DynamoDB 単一テーブルアクセス層（design.md 2章）。

テーブル名は環境変数 ``TABLE_NAME`` から取得。キー設計:
- PK = ``ROOM#<roomId>``
- SK = ``META`` / ``MEMBER#..`` / ``TOKEN#<memberId>#<tokenId>`` / ``HABIT#..``
       / ``ENTRY#<date>#<memberId>#<habitId>`` / ``SKIP#<date>#<memberId>``
       / ``RESULT#<date>``
GSI1（招待トークン）: GSI1PK=``TOKEN#<inviteToken>``
GSI2（アクティブ列挙/日付）: GSI2PK=``ACTIVE``
"""

from __future__ import annotations

import os
import time

_TABLE = None


def _table():
    global _TABLE
    if _TABLE is None:
        # boto3 は Lambda ランタイムに同梱される。遅延 import により、
        # DB にアクセスしない純粋ロジックのテストでは boto3 を不要にする。
        import boto3

        name = os.environ["TABLE_NAME"]
        _TABLE = boto3.resource("dynamodb").Table(name)
    return _TABLE


def _key():
    """boto3 の Key 条件ヘルパを遅延取得する。"""
    from boto3.dynamodb.conditions import Key

    return Key


# ---------- キー組み立て ----------
def pk(room_id: str) -> str:
    return f"ROOM#{room_id}"


def sk_member(member_id: str) -> str:
    return f"MEMBER#{member_id}"


def sk_token(member_id: str, token_id: str) -> str:
    return f"TOKEN#{member_id}#{token_id}"


def sk_habit(member_id: str, habit_id: str) -> str:
    return f"HABIT#{member_id}#{habit_id}"


def sk_entry(date: str, member_id: str, habit_id: str) -> str:
    return f"ENTRY#{date}#{member_id}#{habit_id}"


def sk_skip(date: str, member_id: str) -> str:
    return f"SKIP#{date}#{member_id}"


def sk_result(date: str) -> str:
    return f"RESULT#{date}"


def sk_reaction(date: str, target_member_id: str, from_member_id: str, emoji: str) -> str:
    """リアクション: 日付・対象メンバー・押した人・絵文字の 4 軸で一意。"""
    return f"REACTION#{date}#{target_member_id}#{from_member_id}#{emoji}"


def sk_reaction_prefix(date: str) -> str:
    """当日の全リアクション取得用の SK 前方一致。"""
    return f"REACTION#{date}#"


def sk_poke(date: str, from_member_id: str, target_member_id: str) -> str:
    """つつき: 日付・送信者・相手で一意（1日1回制限に使う）。"""
    return f"POKE#{date}#{from_member_id}#{target_member_id}"


# ---------- 汎用操作 ----------
def put_item(item: dict) -> None:
    _table().put_item(Item=item)


def put_item_if_absent(item: dict, sk_attr="SK") -> bool:
    """同一キーが無い場合のみ登録。登録できたら True。"""
    from botocore.exceptions import ClientError

    try:
        _table().put_item(
            Item=item,
            ConditionExpression="attribute_not_exists(PK) AND attribute_not_exists(SK)",
        )
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
            return False
        raise


def get_item(room_id: str, sk: str) -> dict | None:
    resp = _table().get_item(Key={"PK": pk(room_id), "SK": sk})
    return resp.get("Item")


def query_prefix(room_id: str, sk_prefix: str) -> list[dict]:
    """PK 配下で SK の前方一致を取得する（ページング対応）。"""
    Key = _key()
    items: list[dict] = []
    kwargs = {
        "KeyConditionExpression": Key("PK").eq(pk(room_id)) & Key("SK").begins_with(sk_prefix),
    }
    while True:
        resp = _table().query(**kwargs)
        items.extend(resp.get("Items", []))
        lek = resp.get("LastEvaluatedKey")
        if not lek:
            break
        kwargs["ExclusiveStartKey"] = lek
    return items


def delete_item(room_id: str, sk: str) -> None:
    _table().delete_item(Key={"PK": pk(room_id), "SK": sk})


def update_attributes(room_id: str, sk: str, updates: dict, condition: str | None = None) -> None:
    """指定属性を更新する。condition が指定されれば条件付き更新。"""
    expr_names = {}
    expr_values = {}
    sets = []
    for i, (k, v) in enumerate(updates.items()):
        expr_names[f"#k{i}"] = k
        expr_values[f":v{i}"] = v
        sets.append(f"#k{i} = :v{i}")
    kwargs = {
        "Key": {"PK": pk(room_id), "SK": sk},
        "UpdateExpression": "SET " + ", ".join(sets),
        "ExpressionAttributeNames": expr_names,
        "ExpressionAttributeValues": expr_values,
    }
    if condition:
        kwargs["ConditionExpression"] = condition
    _table().update_item(**kwargs)


# ---------- GSI ----------
def find_room_by_invite_token(invite_token: str) -> dict | None:
    """GSI1 で招待トークンから META アイテムを引く。"""
    Key = _key()
    resp = _table().query(
        IndexName="GSI1",
        KeyConditionExpression=Key("GSI1PK").eq(f"TOKEN#{invite_token}"),
    )
    items = resp.get("Items", [])
    return items[0] if items else None


def list_active_rooms() -> list[dict]:
    """GSI2 で全アクティブルームの META を列挙する（Scan 回避）。"""
    Key = _key()
    items: list[dict] = []
    kwargs = {
        "IndexName": "GSI2",
        "KeyConditionExpression": Key("GSI2PK").eq("ACTIVE"),
    }
    while True:
        resp = _table().query(**kwargs)
        items.extend(resp.get("Items", []))
        lek = resp.get("LastEvaluatedKey")
        if not lek:
            break
        kwargs["ExclusiveStartKey"] = lek
    return items


# ---------- TTL ----------
def ttl_from_now(days: int) -> int:
    """現在から days 日後の Unix 秒（トークンのスライディング TTL 用）。"""
    return int(time.time()) + days * 86400
