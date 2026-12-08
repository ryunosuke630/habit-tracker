/**
 * ハッシュ化ユーティリティ（Web Crypto, SHA-256）。
 * Mock モードでも平文のパスコード・トークンを LocalStorage に残さないために使う。
 * （バックエンドはパスコードを PBKDF2 で保存するが、Mock は検証用のため SHA-256+salt で代替する）
 */

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 文字列を SHA-256 して16進文字列で返す。 */
export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(digest);
}

/** ランダムな salt（16byte, 16進）を生成する。 */
export function randomSaltHex() {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** パスコードを salt 付きでハッシュ化し {hash, salt} を返す。 */
export async function hashPasscode(passcode, salt = randomSaltHex()) {
  const hash = await sha256Hex(`${salt}:${passcode}`);
  return { hash, salt };
}

/** パスコードがハッシュに一致するか検証する。 */
export async function verifyPasscode(passcode, hash, salt) {
  const calc = await sha256Hex(`${salt}:${passcode}`);
  return calc === hash;
}

/** トークン本体を SHA-256 でハッシュ化する（保存用）。 */
export async function hashToken(token) {
  return sha256Hex(token);
}
