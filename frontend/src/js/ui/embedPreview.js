/**
 * Discord Embed ペイロードを画面上に「見た目プレビュー」として描画する。
 * Mock モードで実送信の代わりに表示する（要件 4-13）。
 */

function colorToHex(color) {
  return "#" + Number(color || 0).toString(16).padStart(6, "0");
}

/**
 * @param {HTMLElement} container プレビュー描画先
 * @param {HTMLElement} jsonEl JSON 表示先（<pre>）
 * @param {{embeds: Array}} payload
 */
export function renderEmbedPreview(container, jsonEl, payload) {
  container.replaceChildren();
  const embeds = (payload && payload.embeds) || [];
  for (const embed of embeds) {
    const box = document.createElement("div");
    box.className = "embed-preview";
    box.style.borderLeftColor = colorToHex(embed.color);

    if (embed.title) {
      const t = document.createElement("div");
      t.className = "e-title";
      t.textContent = embed.title;
      box.appendChild(t);
    }
    if (embed.description) {
      const d = document.createElement("div");
      d.className = "e-desc";
      d.textContent = embed.description;
      box.appendChild(d);
    }
    for (const field of embed.fields || []) {
      const f = document.createElement("div");
      f.className = "e-field";
      const n = document.createElement("div");
      n.className = "f-name";
      n.textContent = field.name;
      const v = document.createElement("div");
      v.className = "f-value";
      v.textContent = field.value;
      f.appendChild(n);
      f.appendChild(v);
      box.appendChild(f);
    }
    if (embed.footer && embed.footer.text) {
      const ft = document.createElement("div");
      ft.className = "muted";
      ft.style.fontSize = "12px";
      ft.style.marginTop = "8px";
      ft.textContent = embed.footer.text;
      box.appendChild(ft);
    }
    container.appendChild(box);
  }
  if (jsonEl) jsonEl.textContent = JSON.stringify(payload, null, 2);
}
