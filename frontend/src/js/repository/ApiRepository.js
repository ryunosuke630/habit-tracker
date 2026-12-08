/**
 * ApiRepository: AWS バックエンド（API Gateway HTTP API）に接続する実装。
 * ※ バックエンドAPI実装は次フェーズで整備する。現段階ではインターフェースを
 *   満たす最小実装（fetch 呼び出し・トークン付与・401ハンドリング）を用意する。
 */
import { Repository, RepoError } from "./Repository.js";

const TOKEN_KEY = (roomId) => `hst:token:${roomId}`;

export class ApiRepository extends Repository {
  constructor({ baseUrl, storage = globalThis.localStorage } = {}) {
    super();
    this.baseUrl = (baseUrl || "").replace(/\/+$/, "");
    this.storage = storage;
  }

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

  async _req(method, path, { body, roomId } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (roomId) {
      const s = this.getSession(roomId);
      if (s && s.memberToken) headers["X-Member-Token"] = s.memberToken;
    }
    let res;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new RepoError("NETWORK", "ネットワークエラー", 0);
    }
    if (res.status === 401 && roomId) {
      this.clearSession(roomId); // 401 → セッション破棄（UI 側で再認証誘導）
    }
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = data.error || {};
      throw new RepoError(err.code || "INTERNAL", err.message || "エラー", res.status);
    }
    return data;
  }

  async createRoom(input) {
    const data = await this._req("POST", "/rooms", { body: input });
    if (data.roomId && data.session) this.setSession(data.roomId, data.session);
    return data;
  }
  getRoom(roomId) { return this._req("GET", `/rooms/${roomId}`, { roomId }); }
  getRoomByToken(t) { return this._req("GET", `/rooms/by-token/${t}`); }

  async joinRoom(roomId, body) {
    const data = await this._req("POST", `/rooms/${roomId}/members`, { body });
    if (data.session) this.setSession(roomId, data.session);
    return data;
  }
  async authMember(roomId, body) {
    const data = await this._req("POST", `/rooms/${roomId}/auth`, { body });
    if (data.session) this.setSession(roomId, data.session);
    return data;
  }

  listHabits(roomId) { return this._req("GET", `/rooms/${roomId}/habits`, { roomId }); }
  createHabit(roomId, habit) { return this._req("POST", `/rooms/${roomId}/habits`, { body: habit, roomId }); }
  updateHabit(roomId, habitId, patch) { return this._req("PATCH", `/rooms/${roomId}/habits/${habitId}`, { body: patch, roomId }); }

  getEntries(roomId, date) { return this._req("GET", `/rooms/${roomId}/entries?date=${date}`, { roomId }); }
  putEntry(roomId, habitId, date, entry) { return this._req("PUT", `/rooms/${roomId}/entries/${habitId}?date=${date}`, { body: entry, roomId }); }

  createSkip(roomId, body) { return this._req("POST", `/rooms/${roomId}/skips`, { body, roomId }); }

  getResults(roomId) { return this._req("GET", `/rooms/${roomId}/results`, { roomId }); }
  getAnalytics(roomId) { return this._req("GET", `/rooms/${roomId}/analytics`, { roomId }); }

  updateSettings(roomId, settings) { return this._req("PATCH", `/rooms/${roomId}/settings`, { body: settings, roomId }); }
  putWebhook(roomId, url) { return this._req("PUT", `/rooms/${roomId}/webhook`, { body: { webhookUrl: url }, roomId }); }
  deleteWebhook(roomId) { return this._req("DELETE", `/rooms/${roomId}/webhook`, { roomId }); }
  testWebhook(roomId) { return this._req("POST", `/rooms/${roomId}/webhook/test`, { roomId }); }

  async runDailyJudgeNow() {
    throw new RepoError("NOT_SUPPORTED", "擬似確定は Mock モードのみ利用できます", 400);
  }

  async logout(roomId) {
    try { await this._req("DELETE", `/rooms/${roomId}/sessions/current`, { roomId }); } catch (_) {}
    this.clearSession(roomId);
    return { ok: true };
  }
  async logoutAll(roomId) {
    await this._req("DELETE", `/rooms/${roomId}/sessions`, { roomId });
    this.clearSession(roomId);
    return { ok: true };
  }
  changePasscode(roomId, body) { return this._req("PATCH", `/rooms/${roomId}/members/me/passcode`, { body, roomId }); }
  resetPasscode(roomId, memberId) { return this._req("POST", `/rooms/${roomId}/members/${memberId}/passcode/reset`, { roomId }); }

  updateAvatar(roomId, avatar) { return this._req("PATCH", `/rooms/${roomId}/members/me/avatar`, { body: { avatar }, roomId }); }
  resetAvatar(roomId) { return this._req("DELETE", `/rooms/${roomId}/members/me/avatar`, { roomId }); }

  getReactions(roomId, date) { return this._req("GET", `/rooms/${roomId}/reactions?date=${date}`, { roomId }); }
  toggleReaction(roomId, date, payload) { return this._req("PUT", `/rooms/${roomId}/reactions?date=${date}`, { body: payload, roomId }); }
  pokeMember(roomId, payload) { return this._req("POST", `/rooms/${roomId}/pokes`, { body: payload, roomId }); }
  listPokes(roomId, date) { return this._req("GET", `/rooms/${roomId}/pokes?date=${date}`, { roomId }); }
}
