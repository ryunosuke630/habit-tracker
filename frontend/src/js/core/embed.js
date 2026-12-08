/**
 * Discord Embed ビルダー。バックエンドの common/embed.py と同一仕様。
 * Mock モードでは実送信せず、このビルダーの出力をプレビュー表示する。
 */

export const LIMIT_TITLE = 256;
export const LIMIT_DESCRIPTION = 4096;
export const LIMIT_FIELD_NAME = 256;
export const LIMIT_FIELD_VALUE = 1024;
export const LIMIT_FIELDS_COUNT = 25;
export const LIMIT_EMBED_TOTAL = 6000;

export const COLOR_ALL_DONE = 0x22c55e; // 緑
export const COLOR_INCOMPLETE = 0xef4444; // 赤
export const COLOR_REMINDER = 0xf59e0b; // 黄
export const COLOR_TEST = 0x3b82f6; // 青

// アプリ名（ブランディング統一）。Embed フッターに表記する。
export const APP_NAME = "habilog";

export let ROOM_URL_BASE = "https://example.com/";

/** ルームURL基底を差し替える（Mock プレビュー時に実URLへ合わせる）。 */
export function setRoomUrlBase(base) {
  ROOM_URL_BASE = base;
}

export function truncate(text, limit) {
  if (text == null) return "";
  const s = String(text);
  if (s.length <= limit) return s;
  if (limit <= 1) return s.slice(0, limit);
  return s.slice(0, limit - 1) + "…";
}

function roomUrl(room) {
  return `${ROOM_URL_BASE}?room=${room.inviteToken || ""}`;
}

/** Embed フッター: アプリ名（habilog）＋ルーム名。 */
function footerOf(room) {
  const name = room.name || "";
  return { text: name ? `${APP_NAME} ・ ${name}` : APP_NAME };
}

/**
 * 目標進捗を算出する。goalDays が null/undefined（無期限）なら null。
 * バックエンド embed.py の goal_progress と同一仕様。
 */
export function goalProgress(streak, goalDays) {
  if (goalDays == null) return null;
  const s = Number(streak || 0);
  const goal = Number(goalDays);
  return {
    goalDays: goal,
    streak: s,
    remaining: Math.max(0, goal - s),
    reached: s >= goal,
  };
}

/** 目標進捗を表す説明文の 1 行（無期限なら空文字）。 */
function goalLine(room, streak) {
  const prog = goalProgress(streak, room.goalDays);
  if (!prog) return "";
  if (prog.reached) {
    return `🎯 目標 **${prog.goalDays}日** 達成中（${prog.streak} / ${prog.goalDays}日）`;
  }
  return `🎯 目標進捗 **${prog.streak} / ${prog.goalDays}日**（あと${prog.remaining}日）`;
}

export function embedTextLength(embed) {
  let total = (embed.title || "").length + (embed.description || "").length;
  total += ((embed.footer && embed.footer.text) || "").length;
  total += ((embed.author && embed.author.name) || "").length;
  for (const f of embed.fields || []) {
    total += (f.name || "").length + (f.value || "").length;
  }
  return total;
}

function enforceLimits(embed) {
  embed.title = truncate(embed.title || "", LIMIT_TITLE);
  embed.description = truncate(embed.description || "", LIMIT_DESCRIPTION);

  let fields = embed.fields || [];
  for (const f of fields) {
    f.name = truncate(f.name || "", LIMIT_FIELD_NAME);
    f.value = truncate(f.value || "", LIMIT_FIELD_VALUE);
  }

  if (fields.length > LIMIT_FIELDS_COUNT) {
    const kept = fields.slice(0, LIMIT_FIELDS_COUNT - 1);
    const omitted = fields.length - kept.length;
    kept.push({
      name: "ほか",
      value: truncate(`…他 ${omitted} 件`, LIMIT_FIELD_VALUE),
      inline: false,
    });
    fields = kept;
  }
  embed.fields = fields;

  while (embedTextLength(embed) > LIMIT_EMBED_TOTAL && embed.fields.length > 0) {
    embed.fields.pop();
  }
  if (embedTextLength(embed) > LIMIT_EMBED_TOTAL) {
    const overflow = embedTextLength(embed) - LIMIT_EMBED_TOTAL;
    const desc = embed.description || "";
    embed.description = truncate(desc, Math.max(0, desc.length - overflow));
  }
  return embed;
}

function summarizeMembersField(name, members) {
  const value = !members || members.length === 0
    ? "（なし）"
    : members.map((m) => `・${m}`).join("\n");
  return { name, value: truncate(value, LIMIT_FIELD_VALUE), inline: false };
}

export function buildAllDoneEmbed(room, result) {
  const date = result.date || "";
  const streak = result.streakAfter ?? room.solidarityStreak ?? 0;

  const fields = [summarizeMembersField("✅ 達成メンバー", result.doneMembers || [])];

  const skipped = result.skippedMembers || [];
  if (skipped.length > 0) {
    const lines = skipped.map((s) => `・${s.displayName}（${s.reason || ""}）`);
    fields.push({
      name: "😴 公認スキップ",
      value: truncate(lines.join("\n"), LIMIT_FIELD_VALUE),
      inline: false,
    });
  }

  const lines = [`グループ連帯ストリーク **${streak}日** 継続中 🔥`];
  const gl = goalLine(room, streak);
  if (gl) {
    lines.push(gl);
    const prog = goalProgress(streak, room.goalDays);
    if (prog && prog.streak === prog.goalDays) {
      lines.push(`🎉 ${prog.goalDays}日目標を達成しました！おめでとう！`);
    }
  }
  lines.push(`[ルームを開く](${roomUrl(room)})`);

  return enforceLimits({
    title: `✅ 全員達成！（${date}）`,
    description: lines.join("\n"),
    color: COLOR_ALL_DONE,
    fields,
    footer: footerOf(room),
  });
}

export function buildIncompleteEmbed(room, result) {
  const date = result.date || "";
  const incomplete = result.incompleteMembers || [];

  const fields = [];
  for (const m of incomplete) {
    const habits = (m.missingHabits || []).join("、");
    fields.push({
      name: `❌ ${m.displayName || ""}`,
      value: truncate(`未達成: ${habits}`, LIMIT_FIELD_VALUE),
      inline: false,
    });
  }
  fields.push(summarizeMembersField("✅ 達成メンバー", result.doneMembers || []));

  return enforceLimits({
    title: `⚠️ 未達成あり（${date}）`,
    description: `連帯ストリークは **0 にリセット** されました。\n[ルームを開く](${roomUrl(room)})`,
    color: COLOR_INCOMPLETE,
    fields,
    footer: footerOf(room),
  });
}

export function buildReminderEmbed(room, date, incompleteMembers) {
  const names = (incompleteMembers || []).map((m) => m.displayName || "");
  const lines = ["00:00（JST）の締め切りまであと1時間です。"];
  const gl = goalLine(room, room.solidarityStreak || 0);
  if (gl) lines.push(gl);
  lines.push(`[ルームを開く](${roomUrl(room)})`);
  return enforceLimits({
    title: `⏰ 残り1時間！（${date}）`,
    description: lines.join("\n"),
    color: COLOR_REMINDER,
    fields: [summarizeMembersField("まだ未達成のメンバー", names)],
    footer: footerOf(room),
  });
}

export function buildPokeEmbed(room, fromName, targetName, date, remainingSeconds, missingCount) {
  const rem = Math.max(0, remainingSeconds);
  const hours = Math.floor(rem / 3600);
  const minutes = Math.floor((rem % 3600) / 60);
  return enforceLimits({
    title: `👀 つつかれました！（${date}）`,
    description:
      `**${fromName}** さんが **${targetName}** さんをつつきました！\n` +
      `締め切りまで約 ${hours}時間${minutes}分 / 未達の必須習慣 ${missingCount}件\n` +
      `[ルームを開く](${roomUrl(room)})`,
    color: COLOR_REMINDER,
    footer: footerOf(room),
  });
}

export function buildTestEmbed(room) {
  return enforceLimits({
    title: "🔔 テスト通知",
    description: `「${room.name || ""}」の Discord 連携は正常です。\n[ルームを開く](${roomUrl(room)})`,
    color: COLOR_TEST,
    footer: footerOf(room),
  });
}

export function buildPayload(embed) {
  return { embeds: [embed] };
}
