/**
 * PWA manifest（manifest.webmanifest）の JSON 構文と必須項目・相対パスを検証する。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(__dirname, "..");

test("manifest.webmanifest は妥当な JSON で必須項目を満たす", () => {
  const raw = readFileSync(join(FRONTEND, "manifest.webmanifest"), "utf-8");
  const m = JSON.parse(raw); // 構文エラーならここで失敗
  assert.equal(m.name, "habilog");
  assert.equal(m.short_name, "habilog");
  assert.equal(m.display, "standalone");
  assert.equal(m.theme_color, "#0EA5E9");
  assert.equal(m.background_color, "#F4F8FB");
  // サブパス /habit-tracker/ で動くよう相対の start_url/scope。
  assert.equal(m.start_url, "./");
  assert.equal(m.scope, "./");
  assert.ok(Array.isArray(m.icons) && m.icons.length >= 2);
});

test("manifest のアイコンは相対パスで実在する", () => {
  const m = JSON.parse(readFileSync(join(FRONTEND, "manifest.webmanifest"), "utf-8"));
  for (const ic of m.icons) {
    assert.ok(!ic.src.startsWith("/"), `絶対パス不可: ${ic.src}`);
    assert.ok(!ic.src.startsWith("http"), `外部URL不可: ${ic.src}`);
    assert.ok(existsSync(join(FRONTEND, ic.src)), `欠落: ${ic.src}`);
  }
});

test("512 PNG は有効な PNG シグネチャ", () => {
  const buf = readFileSync(join(FRONTEND, "icons/icon-512.png"));
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.subarray(0, 8).equals(sig));
});
