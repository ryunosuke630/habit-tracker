/**
 * Repository の選択ロジック。config.MODE により Mock / Api を切り替える。
 */
// config.js は index.html の ?v= と連動せず芋づる式に読まれるため、
// バージョンクエリを付けてキャッシュ更新を確実にする（v8: 本番APIモードへ切替）。
import { config } from "../config.js?v=8";
import { MockRepository } from "./MockRepository.js";
import { ApiRepository } from "./ApiRepository.js";

let _repo = null;

/** シングルトンの Repository を返す。 */
export function getRepository() {
  if (_repo) return _repo;
  if (config.MODE === "api") {
    _repo = new ApiRepository({ baseUrl: config.API_BASE_URL });
  } else {
    _repo = new MockRepository({ appBaseUrl: config.APP_BASE_URL });
  }
  return _repo;
}

/** 現在のモード名。 */
export function currentMode() {
  return config.MODE;
}
