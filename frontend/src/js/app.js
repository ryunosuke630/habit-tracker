/**
 * アプリ本体。Repository 層（Mock/Api）経由でデータを操作し、UIを描画する。
 * 画面状態は「ランディング / ルーム」の2ビューと5タブで構成。
 */
import { getRepository, currentMode } from "./repository/index.js";
import { RepoError } from "./repository/Repository.js";
import { jstDateStr, secondsUntilJstMidnight } from "./core/date.js";
import { judgeRoom } from "./core/judge.js";
import {
  $, $$, el, openModal, closeModal, initModals, initTabs, toast, modalError, setText,
} from "./ui/dom.js";
import { renderEmbedPreview } from "./ui/embedPreview.js";

const repo = getRepository();

const state = {
  roomId: null,
  room: null,       // getRoom の公開情報
  habits: [],       // 全メンバーの習慣
  entries: {},      // 当日の記録
  today: jstDateStr(),
  editingHabitId: null,
};

// ---------- 起動 ----------
async function boot() {
  setText("#modeBadge", currentMode() === "mock" ? "Mock モード" : "API モード");
  $("#mockDemoCard").hidden = currentMode() !== "mock";
  initModals();
  initTabs(onTabChange);
  wireLanding();
  wireRoom();
  wireModals();
  startCountdown();

  // URL の ?room=<token> があればそのルームを開く。
  const token = new URLSearchParams(location.search).get("room");
  if (token) {
    try {
      const room = await repo.getRoomByToken(token);
      await enterRoom(room.roomId);
      return;
    } catch (e) {
      toast("招待リンクが無効です", true);
    }
  }
  showLanding();
}

function showLanding() {
  $("#landingView").hidden = false;
  $("#roomView").hidden = true;
  $("#accountBtn").hidden = true;
  setText("#sessionLabel", "");
}

// ---------- ランディング ----------
function wireLanding() {
  $("#openCreateRoom").addEventListener("click", () => openModal("createRoom"));
  $("#openJoinByToken").addEventListener("click", () => openModal("tokenEntry"));
  $("#seedDemoBtn").addEventListener("click", seedDemo);
  $("#resetAllBtn").addEventListener("click", async () => {
    if (repo._resetAll) { await repo._resetAll(); toast("リセットしました"); location.href = location.pathname; }
  });
}

/** Mock デモ: サンプルルーム＋擬似メンバー＋習慣を生成して開く。 */
async function seedDemo() {
  if (currentMode() !== "mock") return;
  const room = await repo.createRoom({ roomName: "朝活部（デモ）", ownerDisplayName: "たろう", passcode: "1234" });
  const roomId = room.roomId;
  await repo.createHabit(roomId, { name: "朝ラン", type: "number", required: true, target: 20 });
  await repo.createHabit(roomId, { name: "読書", type: "check", required: true });
  // 擬似メンバーを追加（Mock 専用補助）。
  if (repo._seedMember) {
    await repo._seedMember(roomId, "はなこ");
    await repo._seedMember(roomId, "じろう");
  }
  toast("サンプルルームを作成しました");
  await enterRoom(roomId);
}

// ---------- ルーム遷移 ----------
async function enterRoom(roomId) {
  state.roomId = roomId;
  state.today = jstDateStr();
  await refreshRoom();
  $("#landingView").hidden = true;
  $("#roomView").hidden = false;
  // 招待トークンを URL に反映（リロード耐性）。
  const url = new URL(location.href);
  url.searchParams.set("room", state.room.inviteToken);
  history.replaceState(null, "", url);
}

async function refreshRoom() {
  state.room = await repo.getRoom(state.roomId);
  state.habits = await repo.listHabits(state.roomId);
  state.entries = await repo.getEntries(state.roomId, state.today);

  const session = repo.getSession(state.roomId);
  const isViewer = !session;
  const isOwner = session && session.role === "owner";

  setText("#roomName", state.room.name);
  setText("#streakValue", state.room.solidarityStreak);
  setText("#sessionLabel", session ? `${session.displayName} としてログイン中` : "閲覧モード");

  // 閲覧者は編集系UIを隠す（要件: 閲覧専用）。
  $("#viewerBanner").hidden = !isViewer;
  $("#accountBtn").hidden = isViewer;
  $("#addHabitBtn").hidden = isViewer;
  $("#openSettingsBtn").hidden = !isOwner;
  $("#runJudgeBtn").hidden = !(currentMode() === "mock" && session);

  renderCompare();
  renderMine();
  renderResults();
  renderHistory();
  renderDiscord(isOwner);
}

function onTabChange(name) {
  if (name === "history") renderHistory();
  if (name === "result") renderResults();
}

// ---------- タブ: 今日の比較 ----------
function membersWithStatus() {
  // 当日の判定入力を組み立て、メンバーごとの状態を算出。
  const members = state.room.members.map((m) => {
    const habits = state.habits
      .filter((h) => h.memberId === m.memberId && !h.archived)
      .map((h) => {
        const e = state.entries[`${m.memberId}:${h.habitId}`] || {};
        return { ...h, done: e.done, value: e.value, note: e.note };
      });
    return { ...m, habits };
  });
  return members;
}

function renderCompare() {
  const grid = $("#compareGrid");
  grid.replaceChildren();
  const session = repo.getSession(state.roomId);
  const me = session ? session.memberId : null;

  // BeReal ぼかし: 自分が必須習慣を全達成するまで他人のメモをぼかす。
  let blurOthers = false;
  if (state.room.settings.blurEnabled && me) {
    const myJudge = judgeRoom({
      streakBefore: 0,
      members: membersWithStatus().filter((m) => m.memberId === me),
    });
    blurOthers = myJudge.status !== "all_done";
  }

  for (const m of membersWithStatus()) {
    const card = document.createElement("div");
    card.className = "member-card";
    const requiredHabits = m.habits.filter((h) => h.required);
    const judged = judgeRoom({ streakBefore: 0, members: [m] });
    let pillClass, pillText;
    if (judged.status === "all_done") {
      pillClass = "status-pill status-done";
      pillText = requiredHabits.length === 0 ? "必須なし" : "達成";
      card.classList.add("is-done");
    } else {
      pillClass = "status-pill status-incomplete";
      pillText = "未達成";
      card.classList.add("is-incomplete");
    }

    // 上段: 丸いイニシャルアバター ＋ 名前 ＋ 達成バッジ（SNSフィード風）
    const avatar = el("div", { class: "avatar", text: initialOf(m.displayName) });
    avatar.style.background = avatarColor(m.displayName);
    card.appendChild(
      el("div", { class: "member-card-top" }, [
        avatar,
        el("div", { class: "who" }, [el("h3", { text: m.displayName })]),
        el("div", { class: "member-status" }, [el("span", { class: pillClass, text: pillText })]),
      ])
    );

    // 必須習慣の達成率プログレスバー
    const total = requiredHabits.length;
    const doneCount = requiredHabits.filter((h) =>
      h.type === "number" ? Number(h.value || 0) >= Number(h.target || 0) : Boolean(h.done)
    ).length;
    const rate = total === 0 ? 100 : Math.round((doneCount / total) * 100);
    const fill = el("div", { class: "progress-fill" });
    fill.style.width = `${rate}%`;
    card.appendChild(el("div", { class: "progress" }, [fill]));

    for (const h of m.habits) {
      const row = document.createElement("div");
      row.className = "habit-mini";
      const left = document.createElement("span");
      const ok = h.type === "number" ? Number(h.value || 0) >= Number(h.target || 0) : Boolean(h.done);
      left.textContent = `${ok ? "✅" : "⬜"} ${h.name}${h.required ? "" : "（任意）"}`;
      const right = document.createElement("span");
      right.className = "muted";
      right.textContent = h.type === "number" ? `${h.value || 0}/${h.target}` : "";
      row.appendChild(left);
      row.appendChild(right);
      card.appendChild(row);
      if (h.note) {
        const isOther = m.memberId !== me;
        const noteSpan = el("span", {
          class: blurOthers && isOther ? "note-blur" : "",
          text: `💬 ${h.note}`,
        });
        card.appendChild(el("div", { class: "habit-mini muted" }, [noteSpan]));
      }
    }
    grid.appendChild(card);
  }
}

// ---------- タブ: 自分の習慣 ----------
function renderMine() {
  const list = $("#myHabitList");
  list.replaceChildren();
  const session = repo.getSession(state.roomId);
  if (!session) {
    list.appendChild(el("p", { class: "muted", text: "閲覧モードでは自分の記録はありません。" }));
    return;
  }
  const mine = state.habits.filter((h) => h.memberId === session.memberId);
  if (mine.length === 0) {
    list.appendChild(
      el("p", { class: "muted", text: "習慣がまだありません。「習慣を追加」から登録してください。" })
    );
  }
  const locked = isTodayLocked();
  for (const h of mine) {
    const e = state.entries[`${session.memberId}:${h.habitId}`] || {};
    const achieved = h.type === "number"
      ? Number(e.value || 0) >= Number(h.target || 0) && e.value != null
      : Boolean(e.done);
    const item = document.createElement("div");
    item.className = "habit-item"
      + (h.archived ? " archived" : "")
      + (!h.archived && achieved ? " is-done" : "");

    const titleChildren = [
      el("strong", { text: h.name }),
      document.createTextNode(" "),
      el("span", { class: `tag ${h.required ? "required" : ""}`, text: h.required ? "必須" : "任意" }),
      document.createTextNode(" "),
      el("span", { class: "tag", text: h.type === "number" ? "数値" : "チェック" }),
    ];
    if (h.archived) {
      titleChildren.push(document.createTextNode(" "));
      titleChildren.push(el("span", { class: "tag", text: "アーカイブ済" }));
    }
    const head = el("div", { class: "habit-item-head" }, [
      el("div", {}, titleChildren),
      el("button", { class: "btn btn-ghost btn-small", text: "編集", onClick: () => openHabitModal(h) }),
    ]);
    item.appendChild(head);

    if (!h.archived) {
      const controls = document.createElement("div");
      controls.className = "habit-controls";
      if (h.type === "check") {
        const chk = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(e.done);
        cb.disabled = locked;
        cb.addEventListener("change", () => saveEntry(h, { done: cb.checked, note: noteInput.value }));
        chk.appendChild(cb);
        chk.appendChild(document.createTextNode(" 達成"));
        controls.appendChild(chk);
      } else {
        const num = document.createElement("input");
        num.type = "number";
        num.value = e.value ?? "";
        num.placeholder = `目標 ${h.target}`;
        num.disabled = locked;
        num.addEventListener("change", () => saveEntry(h, { value: Number(num.value), note: noteInput.value }));
        controls.appendChild(num);
        const span = document.createElement("span");
        span.className = "muted";
        span.textContent = `/ ${h.target}`;
        controls.appendChild(span);
      }
      const noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.placeholder = "一言メモ";
      noteInput.value = e.note || "";
      noteInput.style.flex = "1";
      noteInput.disabled = locked;
      noteInput.addEventListener("change", () => saveEntry(h, {
        done: h.type === "check" ? Boolean(e.done) : undefined,
        value: h.type === "number" ? e.value : undefined,
        note: noteInput.value,
      }));
      controls.appendChild(noteInput);
      item.appendChild(controls);
    }
    list.appendChild(item);
  }

  // スキップ券ボタン。
  if (mine.length > 0 && !locked) {
    const skipBtn = document.createElement("button");
    skipBtn.className = "btn btn-ghost btn-small";
    skipBtn.textContent = "😴 公認スキップ券を使う";
    skipBtn.addEventListener("click", () => openModal("skip"));
    list.appendChild(skipBtn);
  }
  if (locked) {
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "本日分は確定済みのため編集できません。";
    list.appendChild(note);
  }
}

function isTodayLocked() {
  // 比較用に results を確認（Mock では getResults で取得）。
  return (state._results || []).some((r) => r.date === state.today && r.locked);
}

async function saveEntry(habit, entry) {
  try {
    const cur = state.entries[`${repo.getSession(state.roomId).memberId}:${habit.habitId}`] || {};
    const merged = {
      done: entry.done ?? cur.done,
      value: entry.value ?? cur.value,
      note: entry.note ?? cur.note,
    };
    await repo.putEntry(state.roomId, habit.habitId, state.today, merged);
    state.entries = await repo.getEntries(state.roomId, state.today);
    renderCompare();
    toast("保存しました");
  } catch (e) { handleError(e); }
}

// ---------- タブ: 結果発表 ----------
async function renderResults() {
  const board = $("#resultBoard");
  state._results = await repo.getResults(state.roomId);
  board.replaceChildren();
  if (state._results.length === 0) {
    const msg = "まだ確定結果がありません。"
      + (currentMode() === "mock" ? "「00:00を今すぐ擬似実行」で試せます。" : "");
    board.appendChild(el("p", { class: "muted", text: msg }));
    return;
  }
  for (const r of state._results) {
    board.appendChild(resultItem(r));
  }
}

function resultItem(r) {
  const item = document.createElement("div");
  item.className = `result-item ${r.status}`;
  const head = document.createElement("div");
  head.className = "r-date";
  head.textContent = `${r.date} ・ ${r.status === "all_done" ? "✅ 全員達成" : "⚠️ 未達成あり"}（ストリーク ${r.streakAfter}日）`;
  item.appendChild(head);

  if (r.incompleteMembers && r.incompleteMembers.length) {
    const box = el("div", {});
    r.incompleteMembers.forEach((m, i) => {
      if (i > 0) box.appendChild(el("br"));
      box.appendChild(document.createTextNode("❌ "));
      box.appendChild(el("strong", { text: m.displayName }));
      box.appendChild(document.createTextNode(`: ${m.missingHabits.join("、")}`));
    });
    item.appendChild(box);
  }
  if (r.doneMembers && r.doneMembers.length) {
    const d = document.createElement("div");
    d.className = "muted";
    d.textContent = "達成: " + r.doneMembers.join("、");
    item.appendChild(d);
  }
  if (r.skippedMembers && r.skippedMembers.length) {
    const s = document.createElement("div");
    s.className = "muted";
    s.textContent = "スキップ: " + r.skippedMembers.map((x) => `${x.displayName}（${x.reason}）`).join("、");
    item.appendChild(s);
  }
  return item;
}

// ---------- タブ: 履歴・分析 ----------
async function renderHistory() {
  const results = await repo.getResults(state.roomId);
  const list = $("#historyList");
  list.replaceChildren();
  if (results.length === 0) {
    list.appendChild(el("p", { class: "muted", text: "履歴はまだありません。" }));
  } else {
    for (const r of results) list.appendChild(resultItem(r));
  }

  const analytics = await repo.getAnalytics(state.roomId);
  const chart = $("#dowChart");
  chart.replaceChildren();
  const labels = ["月", "火", "水", "木", "金", "土", "日"];
  analytics.byDow.forEach((d, i) => {
    const rate = d.total ? Math.round((d.done / d.total) * 100) : 0;
    const bar = el("span");
    bar.style.height = `${rate}%`; // rate は 0〜100 の整数（ユーザー入力ではない）
    chart.appendChild(
      el("div", { class: "dow-col" }, [
        el("div", { class: "dow-bar" }, [bar]),
        el("div", { text: labels[i] }),
        el("div", { class: "muted", text: `${rate}%` }),
      ])
    );
  });
}

// ---------- タブ: Discord ----------
function renderDiscord(isOwner) {
  const s = state.room.settings;
  $("#notifyToggle").checked = s.notifyEnabled;
  $("#remindToggle").checked = s.remindEnabled;
  $("#blurToggle").checked = s.blurEnabled;
  setText("#webhookStatus", state.room.webhookConfigured
    ? `設定済み（${state.room.webhookTail}）` : "未設定");

  // owner 以外は編集不可。
  ["#webhookInput", "#notifyToggle", "#remindToggle", "#blurToggle",
   "#saveWebhookBtn", "#deleteWebhookBtn", "#testWebhookBtn"].forEach((sel) => {
    $(sel).disabled = !isOwner;
  });
}

// ---------- モーダル配線 ----------
function wireRoom() {
  $("#copyInviteBtn").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}?room=${state.room.inviteToken}`;
    try { await navigator.clipboard.writeText(url); toast("招待リンクをコピーしました"); }
    catch { toast(url); }
  });
  $("#addHabitBtn").addEventListener("click", () => openHabitModal(null));
  $("#joinFromBannerBtn").addEventListener("click", () => {
    $("#joinRoomName").textContent = `「${state.room.name}」に参加します`;
    openModal("join");
  });
  $("#accountBtn").addEventListener("click", () => openModal("account"));
  $("#runJudgeBtn").addEventListener("click", runJudge);
  $("#openSettingsBtn").addEventListener("click", () => {
    $$(".tab").forEach((t) => t.classList.toggle("is-active", t.dataset.tab === "discord"));
    $$(".tab-panel").forEach((p) => { p.hidden = p.dataset.panel !== "discord"; });
  });
}

function wireModals() {
  // 作成
  $("#crSubmit").addEventListener("click", async () => {
    try {
      const room = await repo.createRoom({
        roomName: $("#crName").value.trim(),
        ownerDisplayName: $("#crDisplay").value.trim(),
        passcode: $("#crPass").value,
      });
      closeModal();
      await enterRoom(room.roomId);
      toast("ルームを作成しました");
    } catch (e) { modalError("createRoom", e.message); }
  });

  // 参加
  $("#jnSubmit").addEventListener("click", async () => {
    try {
      await repo.joinRoom(state.roomId, {
        displayName: $("#jnDisplay").value.trim(),
        passcode: $("#jnPass").value,
      });
      closeModal();
      await refreshRoom();
      toast("参加しました");
    } catch (e) { modalError("join", e.message); }
  });

  // トークン入口
  $("#teSubmit").addEventListener("click", async () => {
    try {
      const room = await repo.getRoomByToken($("#teToken").value.trim());
      closeModal();
      await enterRoom(room.roomId);
    } catch (e) { modalError("tokenEntry", e.message); }
  });

  // 習慣
  $("#hbType").addEventListener("change", () => {
    $("#hbTargetRow").hidden = $("#hbType").value !== "number";
  });
  $("#hbSubmit").addEventListener("click", saveHabit);
  $("#hbArchive").addEventListener("click", async () => {
    try {
      await repo.updateHabit(state.roomId, state.editingHabitId, { archived: true });
      closeModal();
      await refreshRoom();
      toast("アーカイブしました");
    } catch (e) { modalError("habit", e.message); }
  });

  // スキップ
  $("#skSubmit").addEventListener("click", async () => {
    try {
      await repo.createSkip(state.roomId, { date: state.today, reason: $("#skReason").value.trim() });
      closeModal();
      await refreshRoom();
      toast("スキップしました");
    } catch (e) { modalError("skip", e.message); }
  });

  // アカウント
  $("#acLogout").addEventListener("click", async () => {
    await repo.logout(state.roomId); closeModal(); location.href = location.pathname + `?room=${state.room.inviteToken}`;
  });
  $("#acLogoutAll").addEventListener("click", async () => {
    try { await repo.logoutAll(state.roomId); closeModal(); location.href = location.pathname + `?room=${state.room.inviteToken}`; }
    catch (e) { modalError("account", e.message); }
  });
  $("#acChange").addEventListener("click", async () => {
    try {
      await repo.changePasscode(state.roomId, { current: $("#acCur").value, next: $("#acNew").value });
      closeModal(); toast("パスコードを変更しました");
    } catch (e) { modalError("account", e.message); }
  });

  // 再認証
  $("#raSubmit").addEventListener("click", async () => {
    try {
      const session = repo.getSession(state.roomId);
      await repo.authMember(state.roomId, { memberId: session?.memberId, passcode: $("#raPass").value });
      closeModal(); await refreshRoom(); toast("再ログインしました");
    } catch (e) { modalError("reauth", e.message); }
  });

  // Discord 保存系
  $("#saveWebhookBtn").addEventListener("click", async () => {
    try {
      await repo.updateSettings(state.roomId, {
        notifyEnabled: $("#notifyToggle").checked,
        remindEnabled: $("#remindToggle").checked,
        blurEnabled: $("#blurToggle").checked,
      });
      const url = $("#webhookInput").value.trim();
      if (url) await repo.putWebhook(state.roomId, url);
      $("#webhookInput").value = "";
      await refreshRoom();
      toast("保存しました");
    } catch (e) { handleError(e); }
  });
  $("#deleteWebhookBtn").addEventListener("click", async () => {
    try { await repo.deleteWebhook(state.roomId); await refreshRoom(); toast("Webhook を削除しました"); }
    catch (e) { handleError(e); }
  });
  $("#testWebhookBtn").addEventListener("click", async () => {
    try {
      const { preview } = await repo.testWebhook(state.roomId);
      showPreview(preview);
      toast(currentMode() === "mock" ? "プレビューを表示しました（実送信なし）" : "テスト通知を送信しました");
    } catch (e) { handleError(e); }
  });
}

function openHabitModal(habit) {
  state.editingHabitId = habit ? habit.habitId : null;
  setText("#habitTitle", habit ? "習慣を編集" : "習慣を追加");
  $("#hbName").value = habit ? habit.name : "";
  $("#hbType").value = habit ? habit.type : "check";
  $("#hbTarget").value = habit && habit.target != null ? habit.target : "";
  $("#hbTargetRow").hidden = $("#hbType").value !== "number";
  $("#hbRequired").checked = habit ? habit.required : true;
  $("#hbArchive").hidden = !habit;
  // 種類は編集時は変更不可にする（記録整合のため）。
  $("#hbType").disabled = Boolean(habit);
  openModal("habit");
}

async function saveHabit() {
  const payload = {
    name: $("#hbName").value.trim(),
    type: $("#hbType").value,
    target: $("#hbType").value === "number" ? Number($("#hbTarget").value) : undefined,
    required: $("#hbRequired").checked,
  };
  if (!payload.name) return modalError("habit", "習慣名を入力してください");
  try {
    if (state.editingHabitId) {
      await repo.updateHabit(state.roomId, state.editingHabitId, {
        name: payload.name, required: payload.required, target: payload.target,
      });
    } else {
      await repo.createHabit(state.roomId, payload);
    }
    closeModal();
    await refreshRoom();
    toast("保存しました");
  } catch (e) { modalError("habit", e.message); }
}

async function runJudge() {
  try {
    const { result, preview } = await repo.runDailyJudgeNow(state.roomId, state.today);
    await refreshRoom();
    // 結果タブへ。
    $$(".tab").forEach((t) => t.classList.toggle("is-active", t.dataset.tab === "result"));
    $$(".tab-panel").forEach((p) => { p.hidden = p.dataset.panel !== "result"; });
    toast(result.status === "all_done" ? "全員達成で確定しました🎉" : "未達成ありで確定しました");
    if (preview) showPreview(preview);
  } catch (e) { handleError(e); }
}

function showPreview(payload) {
  if (!payload) return;
  $("#previewWrap").hidden = false;
  renderEmbedPreview($("#embedPreview"), $("#embedJson"), payload);
}

// ---------- 共通 ----------
function handleError(e) {
  if (e instanceof RepoError && e.status === 401) {
    openModal("reauth");
    return;
  }
  toast(e.message || "エラーが発生しました", true);
}

/** 表示名から 1 文字のイニシャル（アバター用）を取り出す。 */
function initialOf(name) {
  const trimmed = (name || "").trim();
  // Unicode 対応: サロゲートペアを考慮して先頭 1 文字。
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : "?";
}

/** 表示名から安定した HSL 色（アバター背景）を生成する。 */
function avatarColor(name) {
  let hash = 0;
  for (const ch of String(name || "")) {
    hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue} 42% 30%)`;
}



function startCountdown() {
  const tick = () => {
    const total = secondsUntilJstMidnight();
    const hh = String(Math.floor(total / 3600)).padStart(2, "0");
    const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const ss = String(total % 60).padStart(2, "0");
    setText("#countdown", `${hh}:${mm}:${ss}`);
  };
  tick();
  setInterval(tick, 1000);
}

boot();
