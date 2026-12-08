/**
 * アプリ設定（開発用デフォルト）。
 * Mock モードで即座に画面確認できるようにしてある。
 * 本番/APIモードでは MODE を "api" にし、API_BASE_URL を設定する。
 */

/**
 * 現在ページの「ベースURL」を、クエリ・ハッシュ・末尾の index.html を除いて求める。
 * GitHub Pages のサブパス（例: https://ryunosuke630.github.io/habit-tracker/）でも
 * 正しいベースになるよう、origin だけでなく pathname も含める。
 */
function currentBaseUrl() {
  if (typeof location === "undefined") return "http://localhost:8000/";
  // 末尾ファイル名（index.html 等）を除いたディレクトリ部分を基準にする。
  const dir = location.pathname.replace(/[^/]*$/, ""); // 例: "/habit-tracker/"
  return location.origin + (dir || "/");
}

export const config = {
  MODE: "mock",
  API_BASE_URL: "https://your-api-id.execute-api.ap-northeast-1.amazonaws.com",
  // Discord Embed 内「ルームへのリンク」に使うベースURL（サブパス対応）。
  APP_BASE_URL: currentBaseUrl(),
};
