/**
 * アバターのバリデーション（JS）と MockRepository のアバターフロー。
 * バックエンドの test_avatar.py と同一方針（不正形式拒否・サニタイズ）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  validateAvatar,
  isValidAvatarImage,
  sanitizeAvatar,
  AVATAR_IMAGE_MAX_LEN,
} from "../src/js/core/validate.js";
import { MockRepository } from "../src/js/repository/MockRepository.js";
import { RepoError } from "../src/js/repository/Repository.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD";
const WEBP = "data:image/webp;base64,UklGRhIAAABXRUJQVlA4";

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  };
}
const newRepo = () => new MockRepository({ storage: makeStorage(), appBaseUrl: "http://test/" });

// ---------- バリデーション ----------
test("initial / emoji の正常系", () => {
  assert.ok(validateAvatar({ type: "initial", color: "sky" }));
  assert.ok(validateAvatar({ type: "emoji", color: "mint", emoji: "🔥" }));
});

test("不正な色・絵文字は拒否", () => {
  assert.ok(!validateAvatar({ type: "initial", color: "rainbow" }));
  assert.ok(!validateAvatar({ type: "emoji", color: "sky", emoji: "😈" }));
});

test("画像は JPEG/WebP のみ許可、SVG・URL・PNG は拒否", () => {
  assert.ok(isValidAvatarImage(JPEG));
  assert.ok(isValidAvatarImage(WEBP));
  assert.ok(!isValidAvatarImage("data:image/svg+xml;base64,PHN2Zz4="));
  assert.ok(!isValidAvatarImage("https://evil.example/a.jpg"));
  assert.ok(!isValidAvatarImage("data:image/png;base64,iVBORw0KGgo="));
  assert.ok(!isValidAvatarImage("data:image/jpeg;base64,<script>"));
});

test("画像の文字数上限", () => {
  const tooLong = "data:image/jpeg;base64," + "A".repeat(AVATAR_IMAGE_MAX_LEN);
  assert.ok(!isValidAvatarImage(tooLong));
});

test("sanitize は余計なキーを除去", () => {
  assert.deepEqual(
    sanitizeAvatar({ type: "initial", color: "sky", evil: "<script>", image: JPEG }),
    { type: "initial", color: "sky" }
  );
  assert.equal(sanitizeAvatar({ type: "bad" }), null);
  assert.equal(sanitizeAvatar(null), null);
});

// ---------- MockRepository ----------
test("作成時アバター→公開情報に反映、更新・リセットできる", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({
    roomName: "部", ownerDisplayName: "たろう", passcode: "1234",
    avatar: { type: "emoji", color: "sky", emoji: "🔥" },
  });
  const rid = room.roomId;
  const mid = room.session.memberId;
  let pub = await repo.getRoom(rid);
  let me = pub.members.find((m) => m.memberId === mid);
  assert.deepEqual(me.avatar, { type: "emoji", color: "sky", emoji: "🔥" });

  await repo.updateAvatar(rid, { type: "image", image: JPEG });
  pub = await repo.getRoom(rid);
  me = pub.members.find((m) => m.memberId === mid);
  assert.equal(me.avatar.type, "image");
  assert.equal(me.avatar.image, JPEG);

  await repo.resetAvatar(rid);
  pub = await repo.getRoom(rid);
  me = pub.members.find((m) => m.memberId === mid);
  assert.equal(me.avatar, null);
});

test("不正アバターの更新は拒否、閲覧者は更新不可", async () => {
  const repo = newRepo();
  const room = await repo.createRoom({ roomName: "部", ownerDisplayName: "o", passcode: "1234" });
  const rid = room.roomId;
  await assert.rejects(
    () => repo.updateAvatar(rid, { type: "image", image: "https://evil.example/x" }),
    (e) => e instanceof RepoError && e.status === 400
  );
  repo.clearSession(rid); // 閲覧者化
  await assert.rejects(
    () => repo.updateAvatar(rid, { type: "initial", color: "sky" }),
    (e) => e instanceof RepoError && e.status === 403
  );
});
