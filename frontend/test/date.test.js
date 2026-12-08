import { test } from "node:test";
import assert from "node:assert/strict";
import * as dates from "../src/js/core/date.js";

test("jstDateStr は UTC→JST の日付跨ぎを正しく扱う", () => {
  const dt = new Date("2026-12-08T15:30:00Z"); // JST 2026-12-09 00:30
  assert.equal(dates.jstDateStr(dt), "2026-12-09");
});

test("jstDateStr 同日", () => {
  const dt = new Date("2026-12-08T14:00:00Z"); // JST 2026-12-08 23:00
  assert.equal(dates.jstDateStr(dt), "2026-12-08");
});

test("targetDateFromJstMidnight は前日(JST)", () => {
  const dt = new Date("2026-12-08T15:00:00Z"); // JST 2026-12-09 00:00
  assert.equal(dates.targetDateFromJstMidnight(dt), "2026-12-08");
});

test("previousDate 月跨ぎ", () => {
  assert.equal(dates.previousDate("2026-01-01"), "2025-12-31");
});

test("isoUtc", () => {
  const dt = new Date("2026-12-08T15:00:00Z");
  assert.equal(dates.isoUtc(dt), "2026-12-08T15:00:00Z");
});

test("secondsUntilJstMidnight は JST23:00 で 3600", () => {
  const dt = new Date("2026-12-08T14:00:00Z"); // JST 23:00
  assert.equal(dates.secondsUntilJstMidnight(dt), 3600);
});

test("dayOfWeekJst は月曜起点(2026-12-08は火曜=1)", () => {
  assert.equal(dates.dayOfWeekJst("2026-12-08"), 1);
});
