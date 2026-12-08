/**
 * 入力バリデーション。Discord Webhook URL の厳密検証と末尾マスク。
 * バックエンドの common/validate.py と同一仕様。
 */

const WEBHOOK_RE =
  /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/(\d+)\/([A-Za-z0-9_-]+)$/;

/** Discord Webhook URL として正しい形式なら true。前後空白はトリム。 */
export function isValidWebhookUrl(url) {
  if (!url || typeof url !== "string") return false;
  return WEBHOOK_RE.test(url.trim());
}

/** 保存用に前後空白を除去（検証済み前提）。 */
export function normalizeWebhookUrl(url) {
  return url.trim();
}

/** フロント表示用の末尾マスク（例: ...****abcd）。 */
export function maskWebhookTail(url) {
  if (!url) return "";
  const token = url.trim().replace(/\/+$/, "").split("/").pop();
  const tail = token.length >= 4 ? token.slice(-4) : token;
  return `...****${tail}`;
}

/** 4桁数字パスコードか。 */
export function validatePasscode(passcode) {
  return typeof passcode === "string" && /^\d{4}$/.test(passcode);
}

/** 習慣の目標値バリデーション。数値目標型は 0 より大きいこと。 */
export function validateHabitTarget(habitType, target) {
  if (habitType === "number") {
    const n = Number(target);
    return Number.isFinite(n) && n > 0;
  }
  return true;
}

// ---------- アバター（メンバーアイコン）----------
// バックエンド common/validate.py と同一仕様に保つこと。

/** プリセット背景色キー（パステル/クリーン）。 */
export const AVATAR_COLORS = ["sky", "mint", "lavender", "orange", "pink", "slate"];

/** プリセット絵文字。 */
export const AVATAR_EMOJIS = ["🔥", "💪", "📚", "🏃", "💧", "🎧", "🎮", "☕", "🌱", "⭐", "🎯", "🧘"];

/** 画像 Data URL の上限文字数（DynamoDB 無料枠を圧迫しないサイズ）。 */
export const AVATAR_IMAGE_MAX_LEN = 40000;

const AVATAR_IMAGE_PREFIXES = ["data:image/jpeg;base64,", "data:image/webp;base64,"];
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** 画像アバターの Data URL が安全・妥当か（JPEG/WebP base64 のみ、SVG・任意URL拒否）。 */
export function isValidAvatarImage(dataUrl) {
  if (!dataUrl || typeof dataUrl !== "string") return false;
  if (dataUrl.length > AVATAR_IMAGE_MAX_LEN) return false;
  for (const prefix of AVATAR_IMAGE_PREFIXES) {
    if (dataUrl.startsWith(prefix)) {
      const body = dataUrl.slice(prefix.length);
      return body.length > 0 && BASE64_RE.test(body);
    }
  }
  return false;
}

/** アバター設定オブジェクト全体を検証する（None=未設定は許可）。 */
export function validateAvatar(avatar) {
  if (avatar == null) return true;
  if (typeof avatar !== "object") return false;
  if (avatar.type === "initial") {
    return AVATAR_COLORS.includes(avatar.color);
  }
  if (avatar.type === "emoji") {
    return AVATAR_COLORS.includes(avatar.color) && AVATAR_EMOJIS.includes(avatar.emoji);
  }
  if (avatar.type === "image") {
    return isValidAvatarImage(avatar.image);
  }
  return false;
}

/** 検証済みアバターから保存して良い項目のみを取り出す（不正なら null）。 */
export function sanitizeAvatar(avatar) {
  if (avatar == null || !validateAvatar(avatar)) return null;
  if (avatar.type === "initial") return { type: "initial", color: avatar.color };
  if (avatar.type === "emoji") return { type: "emoji", color: avatar.color, emoji: avatar.emoji };
  if (avatar.type === "image") return { type: "image", image: avatar.image };
  return null;
}

// ---------- 目標継続日数（goalDays）----------
// バックエンド common/validate.py と同一仕様に保つこと。
export const GOAL_DAYS_MIN = 1;
export const GOAL_DAYS_MAX = 365;

/** 目標継続日数が妥当か。None(無期限) または 1〜365 の整数のみ許可。 */
export function validateGoalDays(value) {
  if (value == null) return true;
  if (typeof value === "boolean") return false;
  if (typeof value !== "number" || !Number.isInteger(value)) return false;
  return value >= GOAL_DAYS_MIN && value <= GOAL_DAYS_MAX;
}

/** 検証済み goalDays を保存用に正規化（null か整数）。 */
export function normalizeGoalDays(value) {
  return value == null ? null : Math.trunc(value);
}

// ---------- 習慣の実施曜日（daysOfWeek）----------
// 0=日曜 〜 6=土曜。null/省略は「毎日」。バックエンド validate.py と同一仕様。

/** 実施曜日の配列が妥当か。null（毎日）、または 0〜6 の重複なし非空配列のみ許可。 */
export function validateDaysOfWeek(value) {
  if (value == null) return true;
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set();
  for (const d of value) {
    if (typeof d === "boolean" || !Number.isInteger(d)) return false;
    if (d < 0 || d > 6) return false;
    if (seen.has(d)) return false;
    seen.add(d);
  }
  return true;
}

/** 検証済み daysOfWeek を保存用に正規化（null か昇順整数配列）。 */
export function normalizeDaysOfWeek(value) {
  if (value == null) return null;
  return [...value].map((d) => Math.trunc(d)).sort((a, b) => a - b);
}

/** YYYY-MM-DD の曜日を 0=日曜 … 6=土曜 で返す（daysOfWeek 判定用）。 */
export function dayIndexOf(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  // UTC で生成してタイムゾーン非依存にカレンダー曜日を得る（0=日 … 6=土）。
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 習慣がその日付に「対象」か（daysOfWeek 未指定なら常に対象）。 */
export function habitAppliesOn(habit, dateStr) {
  const dow = habit.daysOfWeek;
  if (dow == null) return true;
  return dow.includes(dayIndexOf(dateStr));
}

// ---------- リアクション絵文字 ----------
// バックエンド validate.py と同一。
export const REACTION_EMOJIS = ["🔥", "👏", "✨", "💪"];

/** リアクション絵文字がプリセットに含まれるか。 */
export function isValidReactionEmoji(emoji) {
  return REACTION_EMOJIS.includes(emoji);
}
