/**
 * アプリ設定（開発用デフォルト）。
 * Mock モードで即座に画面確認できるようにしてある。
 * 本番/APIモードでは MODE を "api" にし、API_BASE_URL を設定する。
 */
export const config = {
  MODE: "mock",
  API_BASE_URL: "https://your-api-id.execute-api.ap-northeast-1.amazonaws.com",
  APP_BASE_URL: typeof location !== "undefined" ? location.origin + "/" : "http://localhost:8000/",
};
