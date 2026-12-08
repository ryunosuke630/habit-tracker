/**
 * DOM ユーティリティ: モーダル・タブ・トーストの共通基盤。
 * 要件: [hidden] による表示切替、Esc・背景クリックでモーダルを閉じる。
 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

let _activeModal = null;
let _lastFocus = null;

/** data-modal 名でモーダルを開く。 */
export function openModal(name) {
  const overlay = document.querySelector(`.modal-overlay[data-modal="${name}"]`);
  if (!overlay) return;
  _lastFocus = document.activeElement;
  // エラー表示をクリア。
  const err = overlay.querySelector("[data-error]");
  if (err) err.textContent = "";
  overlay.hidden = false;
  _activeModal = overlay;
  // 最初の入力にフォーカス。
  const focusable = overlay.querySelector("input, select, button:not([data-close])");
  if (focusable) focusable.focus();
}

/** モーダルを閉じる。 */
export function closeModal(overlay = _activeModal) {
  if (!overlay) return;
  overlay.hidden = true;
  if (overlay === _activeModal) _activeModal = null;
  if (_lastFocus && typeof _lastFocus.focus === "function") _lastFocus.focus();
}

/** モーダルの共通イベント（背景クリック・×・Esc）を一度だけ設定する。 */
export function initModals() {
  // 背景クリックで閉じる（モーダル本体のクリックは伝播停止）。
  $$(".modal-overlay").forEach((overlay) => {
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) closeModal(overlay);
    });
    const closeBtn = overlay.querySelector("[data-close]");
    if (closeBtn) closeBtn.addEventListener("click", () => closeModal(overlay));
  });
  // Esc で閉じる。
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && _activeModal) {
      // 再認証モーダルは Esc で閉じない（閉じ無駄を防ぐ）。
      if (_activeModal.dataset.modal === "reauth") return;
      closeModal();
    }
  });
}

/** タブ切替を設定する。パネルは [hidden] で出し分ける。 */
export function initTabs(onChange) {
  $$(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      $$(".tab").forEach((t) => t.classList.toggle("is-active", t === tab));
      const name = tab.dataset.tab;
      $$(".tab-panel").forEach((p) => {
        p.hidden = p.dataset.panel !== name;
      });
      if (onChange) onChange(name);
    });
  });
}

let _toastTimer = null;
/** トースト表示。error=true で赤系。 */
export function toast(message, error = false) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.toggle("error", error);
  el.hidden = false;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
}

/** モーダル内のエラー表示欄にメッセージを出す。 */
export function modalError(name, message) {
  const overlay = document.querySelector(`.modal-overlay[data-modal="${name}"]`);
  const err = overlay && overlay.querySelector("[data-error]");
  if (err) err.textContent = message;
}

/** 安全にテキストを設定（XSS 回避のため textContent を使う）。 */
export function setText(sel, text) {
  const el = typeof sel === "string" ? $(sel) : sel;
  if (el) el.textContent = text;
}

/**
 * 要素を安全に生成する小さなヘルパ。
 * children に文字列を渡すと textContent として扱われる（innerHTML を使わない）。
 * これにより、ユーザー入力（表示名・習慣名・メモ・理由）を DOM に入れても
 * HTML として解釈されず、XSS を構造的に防ぐ。
 *
 * @param {string} tag
 * @param {{class?:string, text?:string, [attr:string]:any}} [props]
 * @param {Array<Node|string>} [children]
 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "html") throw new Error("el(): html は禁止です。text か子要素を使ってください");
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === "disabled" || k === "checked") {
      node[k] = Boolean(v);
    } else {
      node.setAttribute(k, v);
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const c of list) {
    if (c == null) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}
