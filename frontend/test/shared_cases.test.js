/**
 * 共通テストケース JSON（shared/testcases/*.json）を読み込み、
 * JS 実装が Python 実装と同一入力・同一期待値であることを検証する。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { judgeRoom } from "../src/js/core/judge.js";
import { isValidWebhookUrl, maskWebhookTail } from "../src/js/core/validate.js";
import * as embed from "../src/js/core/embed.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHARED = join(__dirname, "..", "..", "shared", "testcases");

function load(name) {
  return JSON.parse(readFileSync(join(SHARED, name), "utf-8"));
}

function sortedIncomplete(items) {
  return [...items]
    .map((i) => ({ displayName: i.displayName, missingHabits: [...i.missingHabits] }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

// ---- judge ----
test("judge: 共通ケースで Python と同一判定", () => {
  const { cases } = load("judge_cases.json");
  for (const c of cases) {
    const got = judgeRoom(c.input);
    const exp = c.expected;
    assert.equal(got.status, exp.status, c.name);
    assert.equal(got.streakAfter, exp.streakAfter, c.name);
    assert.deepEqual([...got.doneMembers].sort(), [...exp.doneMembers].sort(), c.name);
    assert.deepEqual(
      [...got.skippedMembers].sort((a, b) => a.displayName.localeCompare(b.displayName)),
      [...exp.skippedMembers].sort((a, b) => a.displayName.localeCompare(b.displayName)),
      c.name
    );
    assert.deepEqual(
      sortedIncomplete(got.incompleteMembers),
      sortedIncomplete(exp.incompleteMembers),
      c.name
    );
  }
});

// ---- validate ----
test("validate: Webhook URL 判定が共通ケースと一致", () => {
  const data = load("validate_cases.json");
  for (const c of data.validateCases) {
    assert.equal(isValidWebhookUrl(c.url), c.valid, `${c.name}: ${c.url}`);
  }
  for (const c of data.maskCases) {
    assert.equal(maskWebhookTail(c.url), c.tail, c.name);
  }
});

// ---- embed ----
function expand(obj) {
  if (typeof obj === "string") {
    const m = obj.match(/^(.+)_REPEAT_(\d+)$/);
    if (m) return m[1].repeat(Number(m[2]));
    return obj;
  }
  if (Array.isArray(obj)) return obj.map(expand);
  if (obj && typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = expand(v);
    return out;
  }
  return obj;
}

function build(builder, inp) {
  if (builder === "all_done") return embed.buildAllDoneEmbed(inp.room, inp.result);
  if (builder === "incomplete") return embed.buildIncompleteEmbed(inp.room, inp.result);
  if (builder === "reminder")
    return embed.buildReminderEmbed(inp.room, inp.date, inp.incompleteMembers);
  throw new Error(`unknown builder: ${builder}`);
}

function assertLimits(e, limits) {
  assert.ok((e.title || "").length <= limits.title);
  assert.ok((e.description || "").length <= limits.description);
  assert.ok((e.fields || []).length <= limits.fieldsCount);
  for (const f of e.fields || []) {
    assert.ok(f.name.length <= limits.fieldName);
    assert.ok(f.value.length <= limits.fieldValue);
  }
  assert.ok(embed.embedTextLength(e) <= limits.embedTotal);
}

test("embed: 共通ケースで色・Discord制限順守・必須情報含有", () => {
  const data = load("embed_cases.json");
  const limits = data.limits;
  for (const c of data.cases) {
    const inp = expand(c.input);
    const e = build(c.builder, inp);
    const exp = c.expect;
    if ("color" in exp) assert.equal(e.color, exp.color, c.name);
    if ("titleContains" in exp)
      assert.ok(e.title.includes(exp.titleContains), c.name);
    if ("anyTextContains" in exp) {
      const blob = JSON.stringify(e);
      for (const needle of exp.anyTextContains) {
        assert.ok(blob.includes(needle), `${c.name}: '${needle}' not found`);
      }
    }
    if (exp.respectsLimits) assertLimits(e, limits);
  }
});

test("embed: 色定数が仕様通り", () => {
  assert.equal(embed.COLOR_ALL_DONE, 0x22c55e);
  assert.equal(embed.COLOR_INCOMPLETE, 0xef4444);
  assert.equal(embed.COLOR_REMINDER, 0xf59e0b);
});
