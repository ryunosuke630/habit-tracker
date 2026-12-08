/**
 * アプリ設定（本番）。
 * MODE="api" で AWS バックエンドに接続する。
 * ローカルで Mock を使う場合は MODE を "mock" に切り替える。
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
  // 本番: AWS バックエンドに接続する API モード。
  MODE: "api",
  // API Gateway（HTTP API）のベースURL（末尾スラッシュなし）。
  API_BASE_URL: "https://hwl8y9d25i.execute-api.ap-northeast-1.amazonaws.com",
  // Discord Embed 内「ルームへのリンク」に使うベースURL（サブパス対応）。
  APP_BASE_URL: currentBaseUrl(),
};
