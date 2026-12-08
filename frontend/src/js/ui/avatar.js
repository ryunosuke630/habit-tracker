/**
 * アバター（メンバーアイコン）の描画と画像処理。
 * 描画は innerHTML を使わず document.createElement で安全に行う。
 */
import { el } from "./dom.js";
import { AVATAR_COLORS, AVATAR_EMOJIS, isValidAvatarImage } from "../core/validate.js";

// プリセット色キー → 実際の背景/文字色（ライトUIに合うパステル/クリーン）。
export const AVATAR_COLOR_MAP = {
  sky: { bg: "#e0f2fe", fg: "#0369a1" },
  mint: { bg: "#d1fae5", fg: "#047857" },
  lavender: { bg: "#ede9fe", fg: "#6d28d9" },
  orange: { bg: "#ffedd5", fg: "#c2410c" },
  pink: { bg: "#fce7f3", fg: "#be185d" },
  slate: { bg: "#e2e8f0", fg: "#334155" },
};

/** 表示名から 1 文字のイニシャルを取り出す（Unicode 対応）。 */
export function initialOf(name) {
  const trimmed = (name || "").trim();
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : "?";
}

/** 表示名から安定した色キーを選ぶ（アバター未設定時のデフォルト用）。 */
export function defaultColorKey(name) {
  let hash = 0;
  for (const ch of String(name || "")) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/**
 * アバターを表す DOM 要素（div.avatar）を安全に生成する。
 * @param {string} displayName 表示名（デフォルト/イニシャル用）
 * @param {object|null} avatar  {type, color?, emoji?, image?} または null
 * @param {number} [size=42]    一辺のピクセル
 */
export function renderAvatar(displayName, avatar, size = 42) {
  const node = el("div", { class: "avatar" });
  node.style.width = `${size}px`;
  node.style.height = `${size}px`;
  node.style.fontSize = `${Math.round(size * 0.4)}px`;

  const type = avatar && avatar.type;

  if (type === "image" && isValidAvatarImage(avatar.image)) {
    // 画像: img 要素を生成して src に Data URL（検証済み）を設定。innerHTML は不使用。
    const img = document.createElement("img");
    img.src = avatar.image;
    img.alt = "";
    img.decoding = "async";
    img.loading = "lazy";
    img.width = size;
    img.height = size;
    node.classList.add("avatar-image");
    node.appendChild(img);
    return node;
  }

  // initial / emoji / デフォルト。
  const colorKey = (avatar && avatar.color) || defaultColorKey(displayName);
  const color = AVATAR_COLOR_MAP[colorKey] || AVATAR_COLOR_MAP.slate;
  node.style.background = color.bg;
  node.style.color = color.fg;

  if (type === "emoji" && avatar.emoji) {
    node.textContent = avatar.emoji;
  } else {
    node.textContent = initialOf(displayName);
  }
  return node;
}

export { AVATAR_EMOJIS };

/**
 * ユーザーが選んだ画像ファイルを、中央正方形トリミング＋縮小＋圧縮して
 * JPEG（必要なら品質を下げる）または WebP の Data URL にする。
 * - 一辺は maxSize(=128px) 以下
 * - Data URL 文字列は maxChars(=約40000) 以下になるよう品質を段階的に下げる
 * @returns {Promise<string>} data:image/jpeg;base64,... （失敗時は例外）
 */
export async function processImageFile(file, { maxSize = 128, maxChars = 40000 } = {}) {
  if (!file || !file.type || !file.type.startsWith("image/")) {
    throw new Error("画像ファイルを選択してください");
  }
  // SVG は XSS リスクのため受け付けない。
  if (file.type === "image/svg+xml") {
    throw new Error("SVG 画像は使用できません");
  }

  const bitmap = await loadImage(file);
  const srcW = bitmap.width;
  const srcH = bitmap.height;
  const side = Math.min(srcW, srcH); // 正方形トリミングの一辺（元画像基準）
  const sx = Math.floor((srcW - side) / 2);
  const sy = Math.floor((srcH - side) / 2);
  const out = Math.min(maxSize, side); // 出力一辺（拡大はしない）

  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, out, out);
  if (bitmap.close) bitmap.close();

  // JPEG を基本に、品質を段階的に下げて maxChars 以内に収める。
  const qualities = [0.8, 0.7, 0.6, 0.5, 0.4];
  for (const q of qualities) {
    const url = canvas.toDataURL("image/jpeg", q);
    if (url.startsWith("data:image/jpeg") && url.length <= maxChars) {
      return url;
    }
  }
  // それでも大きければ出力サイズを半分にして再試行。
  if (out > 64) {
    const half = Math.max(64, Math.floor(out / 2));
    const c2 = document.createElement("canvas");
    c2.width = half;
    c2.height = half;
    c2.getContext("2d").drawImage(canvas, 0, 0, half, half);
    const url = c2.toDataURL("image/jpeg", 0.5);
    if (url.length <= maxChars) return url;
  }
  throw new Error("画像を十分に圧縮できませんでした。別の画像をお試しください");
}

/** File から画像を読み込む（createImageBitmap があれば優先）。 */
async function loadImage(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch (_) {
      /* フォールバックへ */
    }
  }
  return await new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("画像の読み込みに失敗しました"));
    };
    img.src = url;
  });
}
