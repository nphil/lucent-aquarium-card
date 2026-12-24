import { test } from "node:test";
import assert from "node:assert/strict";
import { clockText, usesAmPm } from "../src/lib/clock-text.ts";

test("times follow the profile, and otherwise its language", () => {
  assert.equal(usesAmPm({ locale: { language: "de", time_format: "12" } }), true);
  assert.equal(usesAmPm({ locale: { language: "en", time_format: "24" } }), false);
  assert.equal(usesAmPm({ locale: { language: "en-US", time_format: "language" } }), true);
  assert.equal(usesAmPm({ locale: { language: "de", time_format: "language" } }), false);
  assert.equal(usesAmPm({ language: "en-US" }), true, "older Home Assistant: only a language");
  assert.equal(usesAmPm({ locale: { language: "not a language", time_format: "language" } }), false);
});

test("midnight, noon and the day after are written the way people say them", () => {
  const twelve = clockText({ locale: { time_format: "12" } });
  assert.deepEqual([0, 5, 540, 720, 780, 1439, 1440 + 60].map(twelve), ["12:00 AM", "12:05 AM", "9:00 AM", "12:00 PM", "1:00 PM", "11:59 PM", "1:00 AM"]);
  const day = clockText({ locale: { time_format: "24" } });
  assert.deepEqual([0, 540, 1439, 1440 + 60].map(day), ["00:00", "09:00", "23:59", "01:00"]);
});
