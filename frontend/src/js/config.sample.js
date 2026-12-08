/**
 * アプリ設定（サンプル）。
 * 実運用では本ファイルを config.js としてコピーし、環境ごとに値を変える。
 * （config.js は .gitignore 対象。GitHub Pages 等でも静的配信できる。）
 */
export const config = {
  // "mock" = LocalStorage で完結（AWS 不要）。"api" = AWS バックエンドに接続。
  MODE: "mock",

  // APIモード時の API Gateway ベースURL（末尾スラッシュなし）。
  API_BASE_URL: "https://your-api-id.execute-api.ap-northeast-1.amazonaws.com",

  // 通知Embed内「ルームへのリンク」に使う、このフロントの公開URL基底。
  APP_BASE_URL: "http://localhost:8000/",
};
