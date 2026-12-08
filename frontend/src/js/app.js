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
import {
  renderAvatar,
  processImageFile,
  AVATAR_COLOR_MAP,
  AVATAR_EMOJIS,
} from "./ui/avatar.js";
import { AVATAR_COLORS, habitAppliesOn, validateDaysOfWeek, REACTION_EMOJIS } from "./core/validate.js";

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
  $("#openCreateRoom").addEventListener("click", () => {
    buildAvatarEditor($("#crAvatar"), () => $("#crDisplay").value, null);
    buildGoalPicker($("#crGoal"), 14); // 既定 14 日
    openModal("createRoom");
  });
  $("#openJoinByToken").addEventListener("click", () => openModal("tokenEntry"));
  $("#seedDemoBtn").addEventListener("click", seedDemo);
  $("#resetAllBtn").addEventListener("click", async () => {
    if (repo._resetAll) { await repo._resetAll(); toast("リセットしました"); location.href = location.pathname; }
  });
}

/** Mock デモ: サンプルルーム＋擬似メンバー＋習慣を生成して開く。 */
async function seedDemo() {
  if (currentMode() !== "mock") return;
  const room = await repo.createRoom({ roomName: "朝活部（デモ）", ownerDisplayName: "たろう", passcode: "1234", goalDays: 14 });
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

  // リアクション集計（閲覧可）と、自分が当日つついた相手（認証時のみ）。
  state.reactions = await repo.getReactions(state.roomId, state.today);
  state.pokedTargets = [];
  if (session) {
    try {
      const pk = await repo.listPokes(state.roomId, state.today);
      state.pokedTargets = pk.pokedTargets || [];
    } catch (_) { state.pokedTargets = []; }
  }

  setText("#roomName", state.room.name);
  setText("#streakValue", state.room.solidarityStreak);
  setText("#sessionLabel", session ? `${session.displayName} としてログイン中` : "閲覧モード");

  // 閲覧者は編集系UIを隠す（要件: 閲覧専用）。
  $("#viewerBanner").hidden = !isViewer;
  $("#accountBtn").hidden = isViewer;
  $("#addHabitBtn").hidden = isViewer;
  $("#openSettingsBtn").hidden = !isOwner;
  $("#runJudgeBtn").hidden = !(currentMode() === "mock" && session);

  renderGoalProgress();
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
      date: state.today,
      members: membersWithStatus().filter((m) => m.memberId === me),
    });
    blurOthers = myJudge.status !== "all_done";
  }

  for (const m of membersWithStatus()) {
    const card = document.createElement("div");
    card.className = "member-card";
    // 今日が対象の必須習慣だけを進捗・達成の対象にする（対象外=休みは除外）。
    const requiredHabits = m.habits.filter(
      (h) => h.required && habitAppliesOn(h, state.today)
    );
    const judged = judgeRoom({ streakBefore: 0, date: state.today, members: [m] });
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

    // 上段: アバター ＋ 名前 ＋ 達成バッジ（SNSフィード風）
    card.appendChild(
      el("div", { class: "member-card-top" }, [
        renderAvatar(m.displayName, m.avatar),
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
      const applies = habitAppliesOn(h, state.today);
      const row = document.createElement("div");
      row.className = "habit-mini" + (applies ? "" : " habit-off");
      const left = document.createElement("span");
      const ok = h.type === "number" ? Number(h.value || 0) >= Number(h.target || 0) : Boolean(h.done);
      // 対象外（休み）は達成/未達の判定を出さず「休み」表示にする。
      left.textContent = applies
        ? `${ok ? "✅" : "⬜"} ${h.name}${h.required ? "" : "（任意）"}`
        : `🛌 ${h.name}`;
      const right = document.createElement("span");
      right.className = "muted";
      if (!applies) {
        right.textContent = "休み";
      } else {
        right.textContent = h.type === "number" ? `${h.value || 0}/${h.target}` : "";
      }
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

    // リアクション & つつく（カード下部）
    card.appendChild(renderReactionsBar(m, me));

    grid.appendChild(card);
  }
}

/** メンバーカード下部のリアクションバー（ピル）＋つつくボタンを生成する。 */
function renderReactionsBar(member, me) {
  const bar = el("div", { class: "reaction-bar" });
  const mine = state.reactions[member.memberId] || {};

  for (const emoji of REACTION_EMOJIS) {
    const froms = mine[emoji] || [];
    const count = froms.length;
    const iReacted = me && froms.includes(me);
    const pill = el("button", {
      type: "button",
      class: "reaction-pill" + (iReacted ? " is-mine" : ""),
      "aria-pressed": iReacted ? "true" : "false",
    }, [
      el("span", { class: "r-emoji", text: emoji }),
      count > 0 ? el("span", { class: "r-count", text: String(count) }) : null,
    ]);
    // 閲覧モードはトグル不可（押下時に 403 が返るため UI でも無効化）。
    if (!me) {
      pill.disabled = true;
    } else {
      pill.addEventListener("click", () => toggleReaction(member.memberId, emoji));
    }
    bar.appendChild(pill);
  }

  // つつくボタン: 自分自身・達成済み・閲覧・確定ロック後は出さない。
  const judged = judgeRoom({ streakBefore: 0, date: state.today, members: [member] });
  const isOther = me && member.memberId !== me;
  const incomplete = judged.status !== "all_done";
  const locked = isTodayLocked();
  if (isOther && incomplete && !locked) {
    const already = state.pokedTargets.includes(member.memberId);
    const pokeBtn = el("button", {
      type: "button",
      class: "poke-btn" + (already ? " is-done" : ""),
      text: already ? "つつき済み" : "👀 つつく",
    });
    pokeBtn.disabled = already;
    if (!already) {
      pokeBtn.addEventListener("click", () => pokeMember(member.memberId));
    }
    bar.appendChild(pokeBtn);
  }
  return bar;
}

async function toggleReaction(targetMemberId, emoji) {
  try {
    const res = await repo.toggleReaction(state.roomId, state.today, { targetMemberId, emoji });
    state.reactions = res.reactions;
    renderCompare();
  } catch (e) { handleError(e); }
}

async function pokeMember(targetMemberId) {
  try {
    const res = await repo.pokeMember(state.roomId, { targetMemberId, date: state.today });
    state.pokedTargets.push(targetMemberId);
    renderCompare();
    if (res.preview) {
      showPreview(res.preview);
      toast("つつきました（Mock: プレビュー表示）");
    } else {
      toast("つつきました！");
    }
  } catch (e) { handleError(e); }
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
    const appliesToday = habitAppliesOn(h, state.today);
    const item = document.createElement("div");
    item.className = "habit-item"
      + (h.archived ? " archived" : "")
      + (!h.archived && !appliesToday ? " habit-off" : "")
      + (!h.archived && appliesToday && achieved ? " is-done" : "");

    const titleChildren = [
      el("strong", { text: h.name }),
      document.createTextNode(" "),
      el("span", { class: `tag ${h.required ? "required" : ""}`, text: h.required ? "必須" : "任意" }),
      document.createTextNode(" "),
      el("span", { class: "tag", text: h.type === "number" ? "数値" : "チェック" }),
      document.createTextNode(" "),
      el("span", { class: "tag", text: daysOfWeekLabel(h.daysOfWeek) }),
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

    // 今日が対象外（休み）なら、記録 UI の代わりに休み表示にする。
    if (!h.archived && !appliesToday) {
      item.appendChild(el("div", { class: "habit-rest", text: "🛌 今日はお休みの曜日です" }));
    }

    if (!h.archived && appliesToday) {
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

// ---------- 実施曜日ピッカー ----------
const DOW_LABELS = ["日", "月", "火", "水", "木", "金", "土"];
const dowDrafts = new WeakMap();

/** daysOfWeek（null=毎日 / 配列）を短い日本語ラベルにする。 */
function daysOfWeekLabel(dow) {
  if (dow == null) return "毎日";
  const set = new Set(dow);
  if (set.size === 7) return "毎日";
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return "平日";
  if (set.size === 2 && set.has(0) && set.has(6)) return "土日";
  return [...dow].sort((a, b) => a - b).map((d) => DOW_LABELS[d]).join("");
}

/** 現在の選択（null=毎日 / 整数配列）を取得する。 */
function getDowDraft(container) {
  return dowDrafts.has(container) ? dowDrafts.get(container) : null;
}

/**
 * 実施曜日の選択 UI を構築する（プリセット＋日〜土トグル、innerHTML 不使用）。
 * 内部状態: null=毎日、または選択済み曜日の Set。
 */
function buildDowPicker(container, current) {
  // null（毎日）は「全曜日選択」と同義として扱い、保存時に全選択なら null 化する。
  let selected = new Set(current == null ? [0, 1, 2, 3, 4, 5, 6] : current);
  container.replaceChildren();

  const presetRow = el("div", { class: "dow-presets" });
  const toggleRow = el("div", { class: "dow-toggles" });

  function commit() {
    // 全曜日選択は「毎日（null）」として保存。空は不可なので毎日にフォールバック。
    if (selected.size === 0) selected = new Set([0, 1, 2, 3, 4, 5, 6]);
    const arr = [...selected].sort((a, b) => a - b);
    dowDrafts.set(container, arr.length === 7 ? null : arr);
    for (const b of toggleRow.children) {
      b.classList.toggle("is-selected", selected.has(Number(b.dataset.dow)));
    }
  }

  const presets = [
    ["毎日", [0, 1, 2, 3, 4, 5, 6]],
    ["平日", [1, 2, 3, 4, 5]],
    ["土日", [0, 6]],
  ];
  for (const [label, days] of presets) {
    presetRow.appendChild(
      el("button", {
        type: "button",
        class: "dow-preset-btn",
        text: label,
        onClick: () => {
          selected = new Set(days);
          commit();
        },
      })
    );
  }

  for (let d = 0; d < 7; d++) {
    const b = el("button", {
      type: "button",
      class: "dow-toggle",
      text: DOW_LABELS[d],
      "data-dow": String(d),
      onClick: () => {
        if (selected.has(d)) selected.delete(d);
        else selected.add(d);
        commit();
      },
    });
    toggleRow.appendChild(b);
  }

  container.appendChild(presetRow);
  container.appendChild(toggleRow);
  commit();
}

// ---------- 目標継続日数ピッカー ----------
const goalDrafts = new WeakMap();

/** ピッカーの現在値（整数 or null＝無期限）を取得する。 */
function getGoalDraft(container) {
  return goalDrafts.has(container) ? goalDrafts.get(container) : null;
}

/**
 * 目標継続日数の選択 UI を構築する（プリセット＋自由入力、innerHTML 不使用）。
 * @param {HTMLElement} container
 * @param {number|null} current
 */
function buildGoalPicker(container, current) {
  let draft = current == null ? null : Number(current);
  goalDrafts.set(container, draft);
  container.replaceChildren();

  const presets = [
    [7, "7日"],
    [14, "14日"],
    [21, "21日"],
    [30, "30日"],
    [null, "無期限"],
  ];
  const btnRow = el("div", { class: "goal-presets" });
  const numInput = el("input", {
    type: "number",
    min: "1",
    max: "365",
    placeholder: "日数(1〜365)",
    class: "goal-input",
  });

  function refresh() {
    goalDrafts.set(container, draft);
    for (const b of btnRow.children) {
      const v = b.dataset.val === "null" ? null : Number(b.dataset.val);
      b.classList.toggle("is-selected", v === draft);
    }
    // 自由入力欄は、プリセット外の値のときのみ値を表示。
    const isPreset = presets.some(([v]) => v === draft);
    numInput.value = draft != null && !isPreset ? String(draft) : numInput.value;
  }

  for (const [val, label] of presets) {
    const b = el("button", {
      type: "button",
      class: "goal-preset-btn",
      text: label,
      "data-val": val === null ? "null" : String(val),
      onClick: () => {
        draft = val;
        if (val === null) numInput.value = "";
        refresh();
      },
    });
    btnRow.appendChild(b);
  }

  numInput.addEventListener("input", () => {
    const raw = numInput.value.trim();
    if (raw === "") return; // 空は無視（プリセット選択を尊重）
    const n = Number(raw);
    draft = Number.isInteger(n) ? n : NaN; // 不正値は NaN にして送信時に弾く
    for (const b of btnRow.children) b.classList.remove("is-selected");
    goalDrafts.set(container, draft);
  });

  container.appendChild(btnRow);
  container.appendChild(numInput);
  refresh();
}

/** ルーム上部の目標進捗バー＋達成バッジを描画する（innerHTML 不使用）。 */
function renderGoalProgress() {
  const box = $("#goalProgress");
  box.replaceChildren();
  const goalDays = state.room.goalDays ?? null;
  if (goalDays == null) {
    box.hidden = true; // 無期限はスッキリ非表示（ストリークのみ）
    return;
  }
  box.hidden = false;
  const streak = Number(state.room.solidarityStreak || 0);
  const remaining = Math.max(0, goalDays - streak);
  const reached = streak >= goalDays;
  const pct = Math.min(100, Math.round((streak / goalDays) * 100));

  const label = el("div", { class: "goal-label" }, [
    el("span", { text: `連帯ストリーク ${streak} / ${goalDays}日` }),
    el("span", { class: "muted", text: reached ? "目標達成" : `あと${remaining}日` }),
  ]);
  const fill = el("div", { class: "goal-bar-fill" });
  fill.style.width = `${pct}%`;
  const bar = el("div", { class: "goal-bar" }, [fill]);
  box.appendChild(label);
  box.appendChild(bar);
  if (reached) {
    box.appendChild(el("div", { class: "goal-badge", text: `🎉 ${goalDays}日目標を達成！` }));
  }
}

// ---------- アバター編集コンポーネント ----------
// 各エディタの現在の下書き（avatar オブジェクト）を container 要素に紐づけて保持。
const avatarDrafts = new WeakMap();

/** エディタの現在値（avatar オブジェクト or null）を取得する。 */
function getAvatarDraft(container) {
  return avatarDrafts.get(container) ?? null;
}

/**
 * アバター編集 UI を container に構築する（innerHTML 不使用）。
 * @param {HTMLElement} container
 * @param {string} displayName プレビュー/イニシャル用の表示名を返す関数 or 文字列
 * @param {object|null} current 初期アバター
 */
function buildAvatarEditor(container, displayNameGetter, current) {
  const nameOf = () =>
    typeof displayNameGetter === "function" ? displayNameGetter() || "?" : displayNameGetter || "?";
  let draft = current ? { ...current } : null;
  avatarDrafts.set(container, draft);

  container.replaceChildren();

  const preview = el("div", { class: "avatar-preview" });
  const previewNote = el("div", { class: "muted avatar-note" });

  const colorRow = el("div", { class: "avatar-colors" });
  const emojiRow = el("div", { class: "avatar-emojis" });
  const fileRow = el("div", { class: "avatar-file" });

  function refresh() {
    avatarDrafts.set(container, draft);
    preview.replaceChildren(renderAvatar(nameOf(), draft, 64));
    // 色・絵文字の選択ハイライト。
    for (const sw of colorRow.children) {
      sw.classList.toggle("is-selected", draft && draft.color === sw.dataset.color);
    }
    for (const em of emojiRow.children) {
      em.classList.toggle(
        "is-selected",
        draft && draft.type === "emoji" && draft.emoji === em.dataset.emoji
      );
    }
    const mode = draft ? draft.type : "initial";
    emojiRow.hidden = mode !== "emoji";
    colorRow.hidden = mode === "image";
    previewNote.textContent =
      mode === "image" ? "アップロードした画像を使用中" : mode === "emoji" ? "絵文字＋背景色" : "イニシャル＋背景色";
  }

  // タイプ切替（イニシャル / 絵文字 / 画像）。
  const typeRow = el("div", { class: "avatar-types" });
  const types = [
    ["initial", "イニシャル"],
    ["emoji", "絵文字"],
    ["image", "画像"],
  ];
  for (const [val, label] of types) {
    typeRow.appendChild(
      el("button", {
        type: "button",
        class: "avatar-type-btn",
        text: label,
        onClick: () => {
          if (val === "initial") {
            draft = { type: "initial", color: (draft && draft.color) || defaultColorKeyOf(nameOf()) };
          } else if (val === "emoji") {
            draft = {
              type: "emoji",
              color: (draft && draft.color) || defaultColorKeyOf(nameOf()),
              emoji: (draft && draft.emoji) || AVATAR_EMOJIS[0],
            };
          } else {
            // 画像はファイル選択で確定。暫定で現状維持（まだ画像未選択ならイニシャルのまま扱い）。
            draft = draft && draft.type === "image" ? draft : { type: "image", image: "" };
          }
          for (const b of typeRow.children) b.classList.toggle("is-selected", b === typeRowBtn(val));
          refresh();
        },
      })
    );
  }
  const typeRowBtn = (val) =>
    Array.from(typeRow.children).find((b) => b.textContent === types.find((t) => t[0] === val)[1]);

  // 色スウォッチ。
  for (const key of AVATAR_COLORS) {
    const sw = el("button", { type: "button", class: "avatar-swatch", "data-color": key, "aria-label": key });
    const c = AVATAR_COLOR_MAP[key];
    sw.style.background = c.bg;
    sw.style.color = c.fg;
    sw.textContent = "A";
    sw.addEventListener("click", () => {
      if (!draft || draft.type === "image") {
        draft = { type: "initial", color: key };
      } else {
        draft = { ...draft, color: key };
      }
      refresh();
    });
    colorRow.appendChild(sw);
  }

  // 絵文字グリッド。
  for (const emo of AVATAR_EMOJIS) {
    const b = el("button", { type: "button", class: "avatar-emoji", "data-emoji": emo, text: emo });
    b.addEventListener("click", () => {
      draft = { type: "emoji", color: (draft && draft.color) || defaultColorKeyOf(nameOf()), emoji: emo };
      refresh();
    });
    emojiRow.appendChild(b);
  }

  // 画像ファイル入力。
  const fileInput = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp" });
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const dataUrl = await processImageFile(file);
      draft = { type: "image", image: dataUrl };
      refresh();
      toast("画像を設定しました");
    } catch (e) {
      toast(e.message || "画像の処理に失敗しました", true);
    } finally {
      fileInput.value = "";
    }
  });
  fileRow.appendChild(fileInput);

  container.appendChild(el("div", { class: "avatar-head" }, [preview, previewNote]));
  container.appendChild(typeRow);
  container.appendChild(colorRow);
  container.appendChild(emojiRow);
  container.appendChild(fileRow);

  // 初期選択ハイライト。
  const initMode = draft ? draft.type : "initial";
  const initBtn = typeRowBtn(initMode);
  if (initBtn) initBtn.classList.add("is-selected");
  refresh();
}

/** defaultColorKey を avatar モジュールに委譲（import 済み関数名の衝突回避）。 */
function defaultColorKeyOf(name) {
  // AVATAR_COLORS から安定選択（avatar.js の defaultColorKey と同じロジック）。
  let hash = 0;
  for (const ch of String(name || "")) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** 現在のルームメンバーから displayName に対応するアバターを引く（確定結果表示用）。 */
function avatarFor(displayName) {
  const members = (state.room && state.room.members) || [];
  const found = members.find((m) => m.displayName === displayName);
  return found ? found.avatar : null;
}

/** 小さなアバター＋名前（＋補足テキスト）のインライン行を安全に生成する。 */
function memberRow(prefix, displayName, suffix) {
  const row = el("div", { class: "member-row" });
  if (prefix) row.appendChild(document.createTextNode(prefix));
  row.appendChild(renderAvatar(displayName, avatarFor(displayName), 22));
  row.appendChild(el("strong", { text: displayName }));
  if (suffix) row.appendChild(document.createTextNode(suffix));
  return row;
}

function resultItem(r) {
  const item = document.createElement("div");
  item.className = `result-item ${r.status}`;
  const head = document.createElement("div");
  head.className = "r-date";
  head.textContent = `${r.date} ・ ${r.status === "all_done" ? "✅ 全員達成" : "⚠️ 未達成あり"}（ストリーク ${r.streakAfter}日）`;
  item.appendChild(head);

  if (r.incompleteMembers && r.incompleteMembers.length) {
    const box = el("div", { class: "member-rows" });
    for (const m of r.incompleteMembers) {
      box.appendChild(memberRow("❌ ", m.displayName, `: ${m.missingHabits.join("、")}`));
    }
    item.appendChild(box);
  }
  if (r.doneMembers && r.doneMembers.length) {
    const box = el("div", { class: "member-rows" });
    for (const name of r.doneMembers) {
      box.appendChild(memberRow("✅ ", name, ""));
    }
    item.appendChild(box);
  }
  if (r.skippedMembers && r.skippedMembers.length) {
    const box = el("div", { class: "member-rows" });
    for (const x of r.skippedMembers) {
      box.appendChild(memberRow("😴 ", x.displayName, `（${x.reason}）`));
    }
    item.appendChild(box);
  }
  return item;
}

// ---------- タブ: 履歴・分析 ----------
async function renderHistory() {
  const results = await repo.getResults(state.roomId);

  renderHeatmap(results);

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

// ---------- カレンダーヒートマップ（草グラフ風）----------
const WEEKS_IN_HEATMAP = 8;

/** 日次結果からその日の達成レベル（CSS クラス）とツールチップ文言を決める。 */
function heatLevelOf(result, memberCount) {
  if (!result) return { cls: "hm-none", label: "記録なし" };
  if (result.status === "all_done") {
    return { cls: "hm-all", label: `全員達成（ストリーク${result.streakAfter}日）` };
  }
  // 一部達成: 達成＋スキップ人数の比率で淡い水色を 2 段階に分ける。
  const done = (result.doneMembers || []).length + (result.skippedMembers || []).length;
  const incomplete = (result.incompleteMembers || []).length;
  const total = memberCount || done + incomplete || 1;
  const ratio = total > 0 ? done / total : 0;
  const cls = ratio >= 0.5 ? "hm-partial-2" : "hm-partial-1";
  return { cls, label: `一部達成（達成${done}人 / 未達${incomplete}人）` };
}

/** YYYY-MM-DD を UTC 基準の Date（カレンダー計算用）にする。 */
function dateFromStr(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function strFromDate(dt) {
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function renderHeatmap(results) {
  const box = $("#heatmap");
  box.replaceChildren();
  const byDate = {};
  for (const r of results) byDate[r.date] = r;
  const memberCount = (state.room.members || []).length;

  // 今日（JST）を含む週の土曜を右端に、過去 WEEKS_IN_HEATMAP 週を並べる。
  const today = dateFromStr(state.today);
  // 週は日曜始まり。今日の週の日曜を求める。
  const todayDow = today.getUTCDay(); // 0=日
  const thisSunday = new Date(today);
  thisSunday.setUTCDate(today.getUTCDate() - todayDow);
  const start = new Date(thisSunday);
  start.setUTCDate(thisSunday.getUTCDate() - (WEEKS_IN_HEATMAP - 1) * 7);

  const grid = el("div", { class: "hm-grid" });
  for (let w = 0; w < WEEKS_IN_HEATMAP; w++) {
    const col = el("div", { class: "hm-col" });
    for (let d = 0; d < 7; d++) {
      const cur = new Date(start);
      cur.setUTCDate(start.getUTCDate() + w * 7 + d);
      const ds = strFromDate(cur);
      const future = ds > state.today;
      const { cls, label } = future
        ? { cls: "hm-future", label: "" }
        : heatLevelOf(byDate[ds], memberCount);
      const cell = el("button", {
        type: "button",
        class: `hm-cell ${cls}`,
        title: future ? ds : `${ds}：${label}`,
        "aria-label": future ? ds : `${ds} ${label}`,
      });
      if (!future) {
        cell.addEventListener("click", () => {
          setText("#heatmapDetail", `${ds}：${label}`);
        });
      } else {
        cell.disabled = true;
      }
      col.appendChild(cell);
    }
    grid.appendChild(col);
  }
  box.appendChild(grid);
}

// ---------- タブ: Discord ----------
function renderDiscord(isOwner) {
  const s = state.room.settings;
  $("#notifyToggle").checked = s.notifyEnabled;
  $("#remindToggle").checked = s.remindEnabled;
  $("#blurToggle").checked = s.blurEnabled;
  setText("#webhookStatus", state.room.webhookConfigured
    ? `設定済み（${state.room.webhookTail}）` : "未設定");

  // 目標継続日数ピッカー（現在値で初期化）。
  buildGoalPicker($("#settingsGoal"), state.room.goalDays ?? null);

  // owner 以外は編集不可。
  ["#webhookInput", "#notifyToggle", "#remindToggle", "#blurToggle",
   "#saveWebhookBtn", "#deleteWebhookBtn", "#testWebhookBtn"].forEach((sel) => {
    $(sel).disabled = !isOwner;
  });
  // 目標ピッカーの操作要素も owner 以外は無効化。
  $$("#settingsGoal button, #settingsGoal input").forEach((elm) => {
    elm.disabled = !isOwner;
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
    buildAvatarEditor($("#jnAvatar"), () => $("#jnDisplay").value, null);
    openModal("join");
  });
  $("#accountBtn").addEventListener("click", () => {
    const session = repo.getSession(state.roomId);
    const me = session && state.room.members.find((m) => m.memberId === session.memberId);
    const current = me ? me.avatar : null;
    buildAvatarEditor($("#acAvatar"), () => (session ? session.displayName : "?"), current);
    openModal("account");
  });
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
      const goalDays = getGoalDraft($("#crGoal"));
      if (goalDays != null && !Number.isInteger(goalDays)) {
        return modalError("createRoom", "目標継続日数は 1〜365 の整数で入力してください");
      }
      const room = await repo.createRoom({
        roomName: $("#crName").value.trim(),
        ownerDisplayName: $("#crDisplay").value.trim(),
        passcode: $("#crPass").value,
        avatar: getAvatarDraft($("#crAvatar")),
        goalDays,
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
        avatar: getAvatarDraft($("#jnAvatar")),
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

  // アカウント: アイコン保存 / リセット
  $("#acAvatarSave").addEventListener("click", async () => {
    try {
      const draft = getAvatarDraft($("#acAvatar"));
      await repo.updateAvatar(state.roomId, draft);
      closeModal();
      await refreshRoom();
      toast("アイコンを保存しました");
    } catch (e) { modalError("account", e.message); }
  });
  $("#acAvatarReset").addEventListener("click", async () => {
    try {
      await repo.resetAvatar(state.roomId);
      closeModal();
      await refreshRoom();
      toast("アイコンをデフォルトに戻しました");
    } catch (e) { modalError("account", e.message); }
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
      const goalDays = getGoalDraft($("#settingsGoal"));
      if (goalDays != null && !Number.isInteger(goalDays)) {
        return toast("目標継続日数は 1〜365 の整数で入力してください", true);
      }
      await repo.updateSettings(state.roomId, {
        notifyEnabled: $("#notifyToggle").checked,
        remindEnabled: $("#remindToggle").checked,
        blurEnabled: $("#blurToggle").checked,
        goalDays,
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
  // 実施曜日ピッカー（既定は毎日）。
  buildDowPicker($("#hbDays"), habit ? (habit.daysOfWeek ?? null) : null);
  openModal("habit");
}

async function saveHabit() {
  const daysOfWeek = getDowDraft($("#hbDays"));
  if (!validateDaysOfWeek(daysOfWeek)) {
    return modalError("habit", "実施する曜日を1つ以上選んでください");
  }
  const payload = {
    name: $("#hbName").value.trim(),
    type: $("#hbType").value,
    target: $("#hbType").value === "number" ? Number($("#hbTarget").value) : undefined,
    required: $("#hbRequired").checked,
    daysOfWeek,
  };
  if (!payload.name) return modalError("habit", "習慣名を入力してください");
  try {
    if (state.editingHabitId) {
      await repo.updateHabit(state.roomId, state.editingHabitId, {
        name: payload.name, required: payload.required, target: payload.target,
        daysOfWeek: payload.daysOfWeek,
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
