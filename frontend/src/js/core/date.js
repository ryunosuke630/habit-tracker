/**
 * JST（Asia/Tokyo, UTC+9）基準の日付ユーティリティ。
 * バックエンドの common/dates.py と同一仕様（ES Modules）。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 現在時刻の Date（UTC 基準の内部表現）。 */
export function nowUtc() {
  return new Date();
}

/** 任意の Date を JST の「見かけ上の UTC」Date に変換する内部ヘルパ。 */
function toJstParts(dt) {
  const shifted = new Date(dt.getTime() + JST_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
    hh: shifted.getUTCHours(),
    mm: shifted.getUTCMinutes(),
    ss: shifted.getUTCSeconds(),
    dow: shifted.getUTCDay(), // 0=日曜
  };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/** JST 日付を YYYY-MM-DD で返す。 */
export function jstDateStr(dt = nowUtc()) {
  const p = toJstParts(dt);
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

/** JST 月を YYYY-MM で返す。 */
export function jstMonthStr(dt = nowUtc()) {
  const p = toJstParts(dt);
  return `${p.y}-${pad2(p.m)}`;
}

/** YYYY-MM-DD から YYYY-MM を取り出す。 */
export function monthOfDate(dateStr) {
  return dateStr.slice(0, 7);
}

/** YYYY-MM-DD の前日を返す。 */
export function previousDate(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** 00:00（JST）起動時の確定対象日（前日・JST基準）。 */
export function targetDateFromJstMidnight(dt = nowUtc()) {
  return previousDate(jstDateStr(dt));
}

/** UTC ISO 8601（...Z）文字列。 */
export function isoUtc(dt = nowUtc()) {
  return dt.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** datetime を Unix 秒（DynamoDB TTL 用）に。 */
export function epochSeconds(dt) {
  return Math.floor(dt.getTime() / 1000);
}

/** 次の JST 00:00 までの残り秒数（カウントダウン用）。 */
export function secondsUntilJstMidnight(dt = nowUtc()) {
  const p = toJstParts(dt);
  const secondsIntoDay = p.hh * 3600 + p.mm * 60 + p.ss;
  return 86400 - secondsIntoDay;
}

/** YYYY-MM-DD の曜日（0=月曜 … 6=日曜）。 */
export function dayOfWeekJst(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=日曜
  return (dow + 6) % 7; // 月曜起点へ変換
}
