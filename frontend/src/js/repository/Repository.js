/**
 * Repository 抽象インターフェース（JSDoc 型定義）。
 * MockRepository / ApiRepository が同一の契約を実装する。
 * UI 層はこのインターフェースのみに依存し、モードを意識しない。
 *
 * すべてのメソッドは Promise を返す。認証が必要な操作は、実装側で
 * roomId ごとに保存したメンバートークンを自動付与する。
 *
 * @typedef {Object} Member
 * @property {string} memberId
 * @property {string} displayName
 * @property {"owner"|"member"} role
 *
 * @typedef {Object} Habit
 * @property {string} habitId
 * @property {string} memberId
 * @property {string} name
 * @property {"check"|"number"} type
 * @property {boolean} required
 * @property {boolean} archived
 * @property {number} [target]
 *
 * @typedef {Object} Session
 * @property {string} memberId
 * @property {string} memberToken
 * @property {string} displayName
 * @property {"owner"|"member"} role
 */

export class Repository {
  /** ルーム作成。作成者をオーナーとして参加し、招待トークンとセッションを返す。 */
  async createRoom(input) { throw new Error("not implemented"); }

  /** ルーム情報取得（Webhook はマスク）。閲覧者も可。 */
  async getRoom(roomId) { throw new Error("not implemented"); }

  /** 招待トークンからルーム概要（参加前の閲覧用）。 */
  async getRoomByToken(inviteToken) { throw new Error("not implemented"); }

  /** メンバー参加（表示名＋4桁パスコード）。端末ごとのトークンを発行。 */
  async joinRoom(roomId, { displayName, passcode }) { throw new Error("not implemented"); }

  /** 既存メンバーの再認証（memberId＋パスコード）。 */
  async authMember(roomId, { memberId, passcode }) { throw new Error("not implemented"); }

  async listHabits(roomId) { throw new Error("not implemented"); }
  async createHabit(roomId, habit) { throw new Error("not implemented"); }
  async updateHabit(roomId, habitId, patch) { throw new Error("not implemented"); }

  async getEntries(roomId, date) { throw new Error("not implemented"); }
  async putEntry(roomId, habitId, date, entry) { throw new Error("not implemented"); }

  async createSkip(roomId, { date, reason }) { throw new Error("not implemented"); }

  async getResults(roomId, range) { throw new Error("not implemented"); }
  async getAnalytics(roomId) { throw new Error("not implemented"); }

  async updateSettings(roomId, settings) { throw new Error("not implemented"); }
  async putWebhook(roomId, url) { throw new Error("not implemented"); }
  async deleteWebhook(roomId) { throw new Error("not implemented"); }
  async testWebhook(roomId) { throw new Error("not implemented"); }

  /** Mock 専用: 当日の 00:00 確定を今すぐ擬似実行する。 */
  async runDailyJudgeNow(roomId) { throw new Error("not implemented"); }

  /** 当該端末のログアウト（現トークン失効＋ローカル削除）。 */
  async logout(roomId) { throw new Error("not implemented"); }
  /** 全端末からログアウト（自分の全トークン失効）。 */
  async logoutAll(roomId) { throw new Error("not implemented"); }

  async changePasscode(roomId, { current, next }) { throw new Error("not implemented"); }
  async resetPasscode(roomId, memberId) { throw new Error("not implemented"); }

  /** 本人のアバターを設定・変更する。 */
  async updateAvatar(roomId, avatar) { throw new Error("not implemented"); }
  /** 本人のアバターをデフォルトへリセットする。 */
  async resetAvatar(roomId) { throw new Error("not implemented"); }

  /** 当日のリアクション集計を取得する（閲覧可）。 */
  async getReactions(roomId, date) { throw new Error("not implemented"); }
  /** 自分のリアクションをトグルする。 */
  async toggleReaction(roomId, date, payload) { throw new Error("not implemented"); }
  /** 未達の相手をつつく（Discord 送信）。 */
  async pokeMember(roomId, payload) { throw new Error("not implemented"); }
  /** 自分が当日つついた相手一覧。 */
  async listPokes(roomId, date) { throw new Error("not implemented"); }

  // --- セッション（roomId ごとに保持）---
  /** @returns {Session|null} */
  getSession(roomId) { throw new Error("not implemented"); }
  setSession(roomId, session) { throw new Error("not implemented"); }
  clearSession(roomId) { throw new Error("not implemented"); }
}

/** アプリ全体で投げる統一エラー（API のエラーコードに対応）。 */
export class RepoError extends Error {
  constructor(code, message, status) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}
