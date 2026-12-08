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
