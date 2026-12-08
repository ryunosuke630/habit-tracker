/**
 * MockRepository: LocalStorage 上でバックエンド相当の挙動を再現する。
 * AWS 非依存で全機能（判定・確定ロック・Discord ペイロードプレビュー）を検証できる。
 */
import { Repository, RepoError } from "./Repository.js";
import { judgeRoom } from "../core/judge.js";
import {
  isValidWebhookUrl,
  maskWebhookTail,
  validatePasscode,
  validateHabitTarget,
  validateAvatar,
  sanitizeAvatar,
  validateGoalDays,
  normalizeGoalDays,
  validateDaysOfWeek,
  normalizeDaysOfWeek,
  isValidReactionEmoji,
  habitAppliesOn,
} from "../core/validate.js";
import {
  buildAllDoneEmbed,
  buildIncompleteEmbed,
  buildReminderEmbed,
  buildTestEmbed,
  buildPokeEmbed,
  buildPayload,
  setRoomUrlBase,
} from "../core/embed.js";
import { jstDateStr, jstMonthStr, monthOfDate, isoUtc, secondsUntilJstMidnight } from "../core/date.js";
import { hashPasscode, verifyPasscode, hashToken } from "../core/hash.js";

const DB_KEY = "hst:db";
const TOKEN_KEY = (roomId) => `hst:token:${roomId}`;
const SKIP_LIMIT_PER_MONTH = 2;

function rid(prefix) {
  const rnd = crypto.getRandomValues(new Uint8Array(12));
  const s = Array.from(rnd, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${s}`;
}

function nowIso() {
  return isoUtc(new Date());
}

export class MockRepository extends Repository {
  constructor({ storage = globalThis.localStorage, appBaseUrl } = {}) {
    super();
    this.storage = storage;
    if (appBaseUrl) setRoomUrlBase(appBaseUrl);
    this._ensureDb();
  }

  // ---------- 低レベル永続化 ----------
  _ensureDb() {
    if (!this.storage.getItem(DB_KEY)) {
      this.storage.setItem(DB_KEY, JSON.stringify({ rooms: {} }));
    }
  }
  _read() {
    return JSON.parse(this.storage.getItem(DB_KEY));
  }
  _write(db) {
    this.storage.setItem(DB_KEY, JSON.stringify(db));
  }
  _room(db, roomId) {
    const room = db.rooms[roomId];
    if (!room) throw new RepoError("NOT_FOUND", "ルームが存在しません", 404);
    return room;
  }

  // ---------- セッション（roomId ごと）----------
  getSession(roomId) {
    const raw = this.storage.getItem(TOKEN_KEY(roomId));
    return raw ? JSON.parse(raw) : null;
  }
  setSession(roomId, session) {
    this.storage.setItem(TOKEN_KEY(roomId), JSON.stringify(session));
  }
  clearSession(roomId) {
    this.storage.removeItem(TOKEN_KEY(roomId));
  }

  _requireSession(roomId) {
    const s = this.getSession(roomId);
    if (!s) throw new RepoError("VIEWER_READONLY", "閲覧モードでは操作できません。参加/ログインしてください", 403);
    // トークンが room の tokens に存在するか（多端末・失効の擬似検証）。
    const db = this._read();
    const room = this._room(db, roomId);
    const member = room.members[s.memberId];
    if (!member) throw new RepoError("UNAUTHORIZED", "セッションが無効です", 401);
    // トークンはハッシュで突き合わせる（平文は保存しない）。
    // _requireSession は同期だが、保存済みセッションに tokenHash を持たせて照合する。
    const sHash = s.tokenHash;
    const token = (member.tokens || []).find((t) => t.tokenHash && t.tokenHash === sHash);
    if (!token) {
      this.clearSession(roomId);
      throw new RepoError("UNAUTHORIZED", "セッションが失効しています。再認証してください", 401);
    }
    // スライディング延長（擬似）。
    token.lastUsedAt = nowIso();
    this._write(db);
    return s;
  }

  _requireOwner(roomId) {
    const s = this._requireSession(roomId);
    if (s.role !== "owner") {
      throw new RepoError("FORBIDDEN", "この操作はルーム作成者のみ可能です", 403);
    }
    return s;
  }

  // ---------- トークン発行（端末ごと・多端末・ハッシュ保存）----------
  async _issueToken(member) {
    const token = rid("mt");
    const tokenHash = await hashToken(token);
    member.tokens = member.tokens || [];
    // 本体(token)は保存せず、ハッシュのみ保持する。
    member.tokens.push({ tokenHash, createdAt: nowIso(), lastUsedAt: nowIso() });
    return { token, tokenHash };
  }

  // ---------- 公開シリアライズ（Webhook マスク）----------
  _publicRoom(room) {
    return {
      roomId: room.roomId,
      name: room.name,
      inviteToken: room.inviteToken,
      inviteUrl: `?room=${room.inviteToken}`,
      settings: { ...room.settings },
      webhookConfigured: Boolean(room.webhookUrl),
      webhookTail: room.webhookUrl ? maskWebhookTail(room.webhookUrl) : "",
      // 目標継続日数（null=無期限）。Embed ビルダーが room.goalDays を参照する。
      goalDays: room.settings.goalDays ?? null,
      solidarityStreak: room.solidarityStreak,
      members: Object.values(room.members).map((m) => ({
        memberId: m.memberId,
        displayName: m.displayName,
        role: m.role,
        avatar: m.avatar ?? null,
      })),
    };
  }

  // ---------- ルーム ----------
  async createRoom({ roomName, ownerDisplayName, passcode, avatar, goalDays }) {
    if (!roomName || !ownerDisplayName) {
      throw new RepoError("VALIDATION_ERROR", "ルーム名と表示名は必須です", 400);
    }
    if (!validatePasscode(passcode)) {
      throw new RepoError("VALIDATION_ERROR", "パスコードは4桁の数字です", 400);
    }
    if (!validateGoalDays(goalDays)) {
      throw new RepoError("VALIDATION_ERROR", "目標継続日数は 1〜365 の整数、または無期限（null）にしてください", 400);
    }
    const db = this._read();
    const roomId = rid("r");
    const inviteToken = rid("t");
    const memberId = rid("m");
    const { hash, salt } = await hashPasscode(passcode);
    const member = {
      memberId, displayName: ownerDisplayName, role: "owner",
      // 平文は保存しない（ハッシュ＋ソルトのみ）。
      passcodeHash: hash, passcodeSalt: salt,
      // 初期アバター（不正値は無視して null＝デフォルト）。
      avatar: sanitizeAvatar(avatar),
      createdAt: nowIso(), tokens: [],
    };
    const { token, tokenHash } = await this._issueToken(member);
    db.rooms[roomId] = {
      roomId, name: roomName, inviteToken,
      settings: {
        blurEnabled: false, notifyEnabled: true, remindEnabled: true,
        goalDays: normalizeGoalDays(goalDays ?? null),
      },
      webhookUrl: "",
      solidarityStreak: 0,
      members: { [memberId]: member },
      habits: {}, entries: {}, skips: {}, results: {},
      reactions: {}, pokes: {},
      createdAt: nowIso(),
    };
    this._write(db);
    const session = { memberId, memberToken: token, tokenHash, displayName: ownerDisplayName, role: "owner" };
    this.setSession(roomId, session);
    return { ...this._publicRoom(db.rooms[roomId]), session };
  }

  async getRoom(roomId) {
    const db = this._read();
    return this._publicRoom(this._room(db, roomId));
  }

  async getRoomByToken(inviteToken) {
    const db = this._read();
    const room = Object.values(db.rooms).find((r) => r.inviteToken === inviteToken);
    if (!room) throw new RepoError("NOT_FOUND", "招待リンクが無効です", 404);
    return this._publicRoom(room);
  }

  // ---------- 参加・認証 ----------
  async joinRoom(roomId, { displayName, passcode, avatar }) {
    if (!displayName) throw new RepoError("VALIDATION_ERROR", "表示名は必須です", 400);
    if (!validatePasscode(passcode)) {
      throw new RepoError("VALIDATION_ERROR", "パスコードは4桁の数字です", 400);
    }
    const db = this._read();
    const room = this._room(db, roomId);
    const memberId = rid("m");
    const { hash, salt } = await hashPasscode(passcode);
    const member = {
      memberId, displayName, role: "member",
      passcodeHash: hash, passcodeSalt: salt,
      avatar: sanitizeAvatar(avatar),
      createdAt: nowIso(), tokens: [],
    };
    const { token, tokenHash } = await this._issueToken(member);
    room.members[memberId] = member;
    this._write(db);
    const session = { memberId, memberToken: token, tokenHash, displayName, role: "member" };
    this.setSession(roomId, session);
    return { ...this._publicRoom(room), session };
  }

  async authMember(roomId, { memberId, passcode }) {
    const db = this._read();
    const room = this._room(db, roomId);
    const member = room.members[memberId];
    if (!member) throw new RepoError("UNAUTHORIZED", "メンバーが存在しません", 401);
    const ok = await verifyPasscode(passcode, member.passcodeHash, member.passcodeSalt);
    if (!ok) {
      throw new RepoError("UNAUTHORIZED", "パスコードが違います", 401);
    }
    const { token, tokenHash } = await this._issueToken(member); // 端末ごとに追加（既存端末を弾かない）
    this._write(db);
    const session = {
      memberId, memberToken: token, tokenHash, displayName: member.displayName, role: member.role,
    };
    this.setSession(roomId, session);
    return { ...this._publicRoom(room), session };
  }

  // ---------- 習慣 ----------
  async listHabits(roomId) {
    const db = this._read();
    const room = this._room(db, roomId);
    return Object.values(room.habits);
  }

  async createHabit(roomId, habit) {
    const s = this._requireSession(roomId);
    if (!validateHabitTarget(habit.type, habit.target)) {
      throw new RepoError("VALIDATION_ERROR", "数値目標は0より大きい値にしてください", 400);
    }
    if (!validateDaysOfWeek(habit.daysOfWeek)) {
      throw new RepoError("VALIDATION_ERROR", "実施曜日は 0〜6 の重複なし配列、または毎日（null）にしてください", 400);
    }
    const db = this._read();
    const room = this._room(db, roomId);
    const habitId = rid("h");
    room.habits[habitId] = {
      habitId, memberId: s.memberId, name: habit.name,
      type: habit.type, required: Boolean(habit.required),
      target: habit.type === "number" ? Number(habit.target) : undefined,
      daysOfWeek: normalizeDaysOfWeek(habit.daysOfWeek ?? null),
      archived: false, createdAt: nowIso(),
    };
    this._write(db);
    return room.habits[habitId];
  }

  async updateHabit(roomId, habitId, patch) {
    const s = this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    const habit = room.habits[habitId];
    if (!habit) throw new RepoError("NOT_FOUND", "習慣が存在しません", 404);
    if (habit.memberId !== s.memberId) {
      throw new RepoError("FORBIDDEN", "本人のみ編集できます", 403);
    }
    if ("name" in patch) habit.name = patch.name;
    if ("required" in patch) habit.required = Boolean(patch.required);
    if ("archived" in patch) habit.archived = Boolean(patch.archived);
    if ("target" in patch && habit.type === "number") {
      if (!validateHabitTarget("number", patch.target)) {
        throw new RepoError("VALIDATION_ERROR", "数値目標は0より大きい値にしてください", 400);
      }
      habit.target = Number(patch.target);
    }
    if ("daysOfWeek" in patch) {
      if (!validateDaysOfWeek(patch.daysOfWeek)) {
        throw new RepoError("VALIDATION_ERROR", "実施曜日は 0〜6 の重複なし配列、または毎日（null）にしてください", 400);
      }
      habit.daysOfWeek = normalizeDaysOfWeek(patch.daysOfWeek);
    }
    this._write(db);
    return habit;
  }

  // ---------- 記録（確定ロック付き）----------
  _assertNotLocked(room, date) {
    if (room.results[date] && room.results[date].locked) {
      throw new RepoError("LOCKED", "この日付は確定済みのため変更できません", 409);
    }
  }

  async getEntries(roomId, date) {
    const db = this._read();
    const room = this._room(db, roomId);
    return room.entries[date] || {};
  }

  async putEntry(roomId, habitId, date, entry) {
    const s = this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    this._assertNotLocked(room, date);
    const habit = room.habits[habitId];
    if (!habit) throw new RepoError("NOT_FOUND", "習慣が存在しません", 404);
    if (habit.memberId !== s.memberId) {
      throw new RepoError("FORBIDDEN", "本人のみ記録できます", 403);
    }
    room.entries[date] = room.entries[date] || {};
    room.entries[date][`${s.memberId}:${habitId}`] = {
      memberId: s.memberId, habitId, date,
      done: Boolean(entry.done),
      value: entry.value != null ? Number(entry.value) : undefined,
      note: entry.note || "",
      updatedAt: nowIso(),
    };
    this._write(db);
    return room.entries[date][`${s.memberId}:${habitId}`];
  }

  // ---------- スキップ（月2回・理由必須）----------
  async createSkip(roomId, { date, reason }) {
    const s = this._requireSession(roomId);
    if (!reason || !reason.trim()) {
      throw new RepoError("VALIDATION_ERROR", "スキップには理由が必要です", 400);
    }
    const db = this._read();
    const room = this._room(db, roomId);
    this._assertNotLocked(room, date);
    const month = monthOfDate(date);
    const used = Object.values(room.skips).filter(
      (sk) => sk.memberId === s.memberId && monthOfDate(sk.date) === month
    ).length;
    if (used >= SKIP_LIMIT_PER_MONTH) {
      throw new RepoError("SKIP_LIMIT_EXCEEDED", `スキップは月${SKIP_LIMIT_PER_MONTH}回までです`, 409);
    }
    room.skips[`${date}:${s.memberId}`] = {
      date, memberId: s.memberId, reason: reason.trim(), month, createdAt: nowIso(),
    };
    this._write(db);
    return { date, reason: reason.trim(), remaining: SKIP_LIMIT_PER_MONTH - used - 1 };
  }

  // ---------- 判定（確定）----------
  _buildJudgeInput(room, date) {
    const entries = room.entries[date] || {};
    const members = Object.values(room.members).map((m) => {
      const skip = room.skips[`${date}:${m.memberId}`];
      const habits = Object.values(room.habits)
        .filter((h) => h.memberId === m.memberId)
        .map((h) => {
          const e = entries[`${m.memberId}:${h.habitId}`] || {};
          return {
            habitId: h.habitId, name: h.name, type: h.type,
            required: h.required, archived: h.archived, target: h.target,
            daysOfWeek: h.daysOfWeek ?? null,
            done: e.done, value: e.value,
          };
        });
      return {
        memberId: m.memberId, displayName: m.displayName,
        skipped: Boolean(skip), skipReason: skip ? skip.reason : undefined,
        habits,
      };
    });
    return { streakBefore: room.solidarityStreak, date, members };
  }

  _confirm(room, date) {
    // 冪等: 既に確定済みなら再計算しない。
    if (room.results[date] && room.results[date].locked) {
      return room.results[date];
    }
    const judged = judgeRoom(this._buildJudgeInput(room, date));
    room.solidarityStreak = judged.streakAfter;
    const result = {
      date, ...judged, locked: true, confirmedAt: nowIso(),
      discordNotifiedAt: null, discordStatus: "skipped",
    };
    room.results[date] = result;
    return result;
  }

  _notificationPayload(room, result) {
    const embed =
      result.status === "all_done"
        ? buildAllDoneEmbed(this._publicRoom(room), result)
        : buildIncompleteEmbed(this._publicRoom(room), result);
    return buildPayload(embed);
  }

  /** Mock 専用: 当日の 00:00 確定を今すぐ擬似実行し、Discord プレビューを返す。 */
  async runDailyJudgeNow(roomId, date = jstDateStr()) {
    this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    const result = this._confirm(room, date);

    let preview = null;
    if (room.settings.notifyEnabled && room.webhookUrl) {
      preview = this._notificationPayload(room, result);
      result.discordStatus = "preview"; // Mock では実送信しない
      result.discordNotifiedAt = nowIso();
    }
    this._write(db);
    return { result, preview, sent: false };
  }

  // ---------- 結果・分析 ----------
  async getResults(roomId) {
    const db = this._read();
    const room = this._room(db, roomId);
    return Object.values(room.results).sort((a, b) => (a.date < b.date ? 1 : -1));
  }

  async getAnalytics(roomId) {
    const db = this._read();
    const room = this._room(db, roomId);
    const results = Object.values(room.results);
    // 曜日別達成率（all_done を達成とみなす簡易集計）。
    const byDow = Array.from({ length: 7 }, () => ({ done: 0, total: 0 }));
    for (const r of results) {
      const [y, m, d] = r.date.split("-").map(Number);
      const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
      byDow[dow].total += 1;
      if (r.status === "all_done") byDow[dow].done += 1;
    }
    return { results, byDow };
  }

  // ---------- 設定・Webhook（owner のみ）----------
  async updateSettings(roomId, settings) {
    this._requireOwner(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    for (const key of ["blurEnabled", "notifyEnabled", "remindEnabled"]) {
      if (key in settings) room.settings[key] = Boolean(settings[key]);
    }
    if ("goalDays" in settings) {
      if (!validateGoalDays(settings.goalDays)) {
        throw new RepoError("VALIDATION_ERROR", "目標継続日数は 1〜365 の整数、または無期限（null）にしてください", 400);
      }
      room.settings.goalDays = normalizeGoalDays(settings.goalDays);
    }
    this._write(db);
    return this._publicRoom(room);
  }

  async putWebhook(roomId, url) {
    this._requireOwner(roomId);
    if (!isValidWebhookUrl(url)) {
      throw new RepoError("INVALID_WEBHOOK_URL", "Discord Webhook URL の形式が不正です", 400);
    }
    const db = this._read();
    const room = this._room(db, roomId);
    room.webhookUrl = url.trim();
    this._write(db);
    return { webhookConfigured: true, webhookTail: maskWebhookTail(room.webhookUrl) };
  }

  async deleteWebhook(roomId) {
    this._requireOwner(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    room.webhookUrl = "";
    this._write(db);
    return { webhookConfigured: false, webhookTail: "" };
  }

  async testWebhook(roomId) {
    this._requireOwner(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    if (!room.webhookUrl) {
      throw new RepoError("VALIDATION_ERROR", "先に Webhook URL を登録してください", 400);
    }
    // Mock: 実送信せず Embed プレビューを返す。
    const preview = buildPayload(buildTestEmbed(this._publicRoom(room)));
    return { sent: false, preview };
  }

  // ---------- セッション運用 ----------
  async logout(roomId) {
    const s = this.getSession(roomId);
    if (s) {
      const db = this._read();
      const room = db.rooms[roomId];
      const member = room && room.members[s.memberId];
      if (member) {
        member.tokens = (member.tokens || []).filter((t) => t.tokenHash !== s.tokenHash);
        this._write(db);
      }
    }
    this.clearSession(roomId);
    return { ok: true };
  }

  async logoutAll(roomId) {
    const s = this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    room.members[s.memberId].tokens = [];
    this._write(db);
    this.clearSession(roomId);
    return { ok: true };
  }

  async changePasscode(roomId, { current, next }) {
    const s = this._requireSession(roomId);
    if (!validatePasscode(next)) {
      throw new RepoError("VALIDATION_ERROR", "新しいパスコードは4桁の数字です", 400);
    }
    const db = this._read();
    const room = this._room(db, roomId);
    const member = room.members[s.memberId];
    const ok = await verifyPasscode(current || "", member.passcodeHash, member.passcodeSalt);
    if (!ok) {
      throw new RepoError("UNAUTHORIZED", "現在のパスコードが違います", 401);
    }
    const { hash, salt } = await hashPasscode(next);
    member.passcodeHash = hash;
    member.passcodeSalt = salt;
    // パスコード変更時は他端末を失効（現端末のみ残す）。
    member.tokens = (member.tokens || []).filter((t) => t.tokenHash === s.tokenHash);
    this._write(db);
    return { ok: true };
  }

  async resetPasscode(roomId, memberId) {
    this._requireOwner(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    const member = room.members[memberId];
    if (!member) throw new RepoError("NOT_FOUND", "メンバーが存在しません", 404);
    const temp = String(Math.floor(1000 + Math.random() * 9000));
    const { hash, salt } = await hashPasscode(temp);
    member.passcodeHash = hash;
    member.passcodeSalt = salt;
    member.tokens = []; // 全端末失効
    this._write(db);
    return { memberId, tempPasscode: temp };
  }

  // ---------- アバター（本人のみ）----------
  async updateAvatar(roomId, avatar) {
    const s = this._requireSession(roomId);
    if (!validateAvatar(avatar)) {
      throw new RepoError("VALIDATION_ERROR", "アバターの形式が不正です", 400);
    }
    const clean = sanitizeAvatar(avatar);
    const db = this._read();
    const room = this._room(db, roomId);
    room.members[s.memberId].avatar = clean;
    this._write(db);
    return { avatar: clean };
  }

  async resetAvatar(roomId) {
    const s = this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    room.members[s.memberId].avatar = null;
    this._write(db);
    return { avatar: null };
  }

  // ---------- リアクション / つつく ----------
  _missingRequiredCount(room, targetMemberId, date) {
    const entries = room.entries[date] || {};
    const habits = Object.values(room.habits).filter(
      (h) => h.memberId === targetMemberId && h.required && !h.archived && habitAppliesOn(h, date)
    );
    let missing = 0;
    for (const h of habits) {
      const e = entries[`${targetMemberId}:${h.habitId}`] || {};
      const ok = h.type === "number"
        ? Number(e.value || 0) >= Number(h.target || 0)
        : Boolean(e.done);
      if (!ok) missing += 1;
    }
    return missing;
  }

  _aggregateReactions(room, date) {
    // reactions は { "<date>#<target>#<from>#<emoji>": true } で保持。
    const out = {};
    for (const key of Object.keys(room.reactions || {})) {
      const [d, target, frm, emoji] = key.split("#");
      if (d !== date) continue;
      out[target] = out[target] || {};
      out[target][emoji] = out[target][emoji] || [];
      out[target][emoji].push(frm);
    }
    return out;
  }

  async getReactions(roomId, date) {
    const db = this._read();
    const room = this._room(db, roomId);
    return this._aggregateReactions(room, date);
  }

  async toggleReaction(roomId, date, { targetMemberId, emoji }) {
    const s = this._requireSession(roomId);
    if (!isValidReactionEmoji(emoji)) {
      throw new RepoError("VALIDATION_ERROR", "使用できない絵文字です", 400);
    }
    const db = this._read();
    const room = this._room(db, roomId);
    if (!room.members[targetMemberId]) {
      throw new RepoError("NOT_FOUND", "対象メンバーが存在しません", 404);
    }
    room.reactions = room.reactions || {};
    const key = `${date}#${targetMemberId}#${s.memberId}#${emoji}`;
    let active;
    if (room.reactions[key]) {
      delete room.reactions[key];
      active = false;
    } else {
      room.reactions[key] = true;
      active = true;
    }
    this._write(db);
    return { active, reactions: this._aggregateReactions(room, date) };
  }

  async pokeMember(roomId, { targetMemberId, date = jstDateStr() }) {
    const s = this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    if (targetMemberId === s.memberId) {
      throw new RepoError("VALIDATION_ERROR", "自分自身はつつけません", 400);
    }
    const target = room.members[targetMemberId];
    if (!target) throw new RepoError("NOT_FOUND", "対象メンバーが存在しません", 404);
    if (room.results[date] && room.results[date].locked) {
      throw new RepoError("LOCKED", "この日付は確定済みのため操作できません", 409);
    }
    const missing = this._missingRequiredCount(room, targetMemberId, date);
    if (missing <= 0) {
      throw new RepoError("ALREADY_DONE", "相手はすでに達成済みです", 409);
    }
    if (!room.webhookUrl) {
      throw new RepoError("WEBHOOK_NOT_CONFIGURED", "Webhook未設定のため送信できません", 400);
    }
    // 1日1回制限（同一送信者→同一相手）。
    room.pokes = room.pokes || {};
    const pkey = `${date}#${s.memberId}#${targetMemberId}`;
    if (room.pokes[pkey]) {
      throw new RepoError("POKE_LIMIT", "今日はこの相手を既につつきました", 429);
    }
    room.pokes[pkey] = { createdAt: nowIso() };
    this._write(db);
    // Mock: 実送信せず Embed プレビューを返す。
    const preview = buildPayload(
      buildPokeEmbed(this._publicRoom(room), s.displayName, target.displayName, date,
        secondsUntilJstMidnight(), missing)
    );
    return { poked: true, sent: false, preview };
  }

  async listPokes(roomId, date) {
    const s = this._requireSession(roomId);
    const db = this._read();
    const room = this._room(db, roomId);
    const prefix = `${date}#${s.memberId}#`;
    const pokedTargets = Object.keys(room.pokes || {})
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.split("#")[2]);
    return { pokedTargets };
  }

  // ---------- Mock デバッグ補助 ----------
  /** 擬似的な別メンバーを一括追加（UI の「擬似複数ユーザー」用）。 */
  async _seedMember(roomId, displayName, passcode = "0000") {
    const db = this._read();
    const room = this._room(db, roomId);
    const memberId = rid("m");
    const { hash, salt } = await hashPasscode(passcode);
    room.members[memberId] = {
      memberId, displayName, role: "member",
      passcodeHash: hash, passcodeSalt: salt,
      createdAt: nowIso(), tokens: [],
    };
    this._write(db);
    return room.members[memberId];
  }

  /** LocalStorage を全消去（デモのリセット）。 */
  async _resetAll() {
    this.storage.removeItem(DB_KEY);
    for (let i = this.storage.length - 1; i >= 0; i--) {
      const k = this.storage.key(i);
      if (k && k.startsWith("hst:token:")) this.storage.removeItem(k);
    }
    this._ensureDb();
  }
}
