import { test } from "node:test";
import assert from "node:assert/strict";
import { clockText } from "../src/lib/clock-text.ts";
import { dailyNote, dailyRefusal, dailySpan, hoursUsedUp, nowIn, offAt, readDailyHours, usedText, type DailyHours } from "../src/lib/daily-hours.ts";
import type { DailyHoursConfig, HassEntityState } from "../src/types.ts";

const ZONE = "America/New_York";
const CONFIG: DailyHoursConfig = { every_day: "input_boolean.every_day", start: "input_datetime.start", hours: "input_number.hours", used: "sensor.used" };
const clock = clockText({ locale: { language: "en", time_format: "12" } });
/** A moment on 24 December 2026 in New York (UTC-5). */
const at = (time: string): number => Date.parse(`2026-12-24T${time}-05:00`);
const now = (time: string) => nowIn(ZONE, at(time));

const entity = (entity_id: string, state: string, attributes: Record<string, unknown> = {}, last_updated = "2026-12-24T14:00:00Z"): HassEntityState => ({ entity_id, state, attributes, last_changed: last_updated, last_updated });
const states = (used: string, countedAt = "09:00:00", more: Partial<Record<keyof DailyHoursConfig, string>> = {}): Record<string, HassEntityState> => ({
  [CONFIG.every_day!]: entity(CONFIG.every_day!, more.every_day ?? "on"),
  [CONFIG.start]: entity(CONFIG.start, more.start ?? "09:00:00"),
  [CONFIG.hours]: entity(CONFIG.hours, more.hours ?? "8.0", { min: 1, max: 8, step: 1 }),
  [CONFIG.used]: entity(CONFIG.used, used, {}, new Date(at(countedAt)).toISOString()),
});
const read = (...args: Parameters<typeof states>): DailyHours => {
  const daily = readDailyHours(states(...args), CONFIG);
  assert.ok(daily);
  return daily;
};

test("the helpers are read into minutes and hours, with the limits of the hours", () => {
  assert.deepEqual(read("2.5", "11:30:00"), { everyDay: true, start: 540, hours: 8, min: 1, max: 8, used: 2.5, countedMs: at("11:30:00") });
});

test("without a start time or hours there is nothing to show; without a count it is not guessed", () => {
  assert.equal(readDailyHours(states("1", "10:00:00", { start: "unknown" }), CONFIG), null);
  assert.equal(readDailyHours(states("1", "10:00:00", { hours: "unavailable" }), CONFIG), null);
  assert.equal(readDailyHours({}, CONFIG), null);
  const uncounted = read("unavailable");
  assert.equal(uncounted.used, null);
  assert.equal(offAt(uncounted, now("10:00:00")), null);
  assert.equal(dailyNote(uncounted, true, now("10:00:00"), clock), "", "on, but nobody knows until when");
  assert.equal(hoursUsedUp(uncounted), false);
  assert.equal(usedText(uncounted, clock), "");
});

test("on since the start time it says when it goes off, to the nearest minute", () => {
  assert.equal(dailyNote(read("2.5", "11:30:00"), true, now("11:30:40"), clock), "Until 5:00 PM");
  // The count began 0.4 s late and was read 20 s ago: still five o'clock.
  assert.equal(dailyNote(read(String(2.5 - 0.4 / 3600), "11:30:00"), true, now("11:30:20"), clock), "Until 5:00 PM");
});

test("switched off for an hour in between, it runs an hour longer", () => {
  assert.equal(dailyNote(read("3", "13:00:00"), true, now("13:00:30"), clock), "Until 6:00 PM");
});

test("still on at the next start time, the hours begin again there", () => {
  // Two hours used, switched on by hand at 8 PM: six more would end at 2 AM, before the next start.
  assert.equal(dailyNote(read("2", "20:00:00"), true, now("20:00:10"), clock), "Until 2:00 AM");
  // At 7 AM six hours would pass the 9 AM start, so it is 9 AM plus eight hours.
  assert.equal(dailyNote(read("2", "07:00:00"), true, now("07:00:10"), clock), "Until 5:00 PM");
});

test("off, it says when it comes on next, or that only a hand does", () => {
  assert.equal(dailyNote(read("0", "08:00:00"), false, now("08:00:00"), clock), "Next: 9:00 AM");
  assert.equal(dailyNote(read("8.02", "17:01:00"), false, now("17:05:00"), clock), "Next: 9:00 AM tomorrow");
  assert.equal(dailyNote(read("0", "08:00:00", { every_day: "off" }), false, now("08:00:00"), clock), "Only by hand");
  assert.equal(dailyNote(read("1", "10:00:00", { every_day: "off" }), true, now("10:00:00"), clock), "Until 5:00 PM", "switched on by hand it still ends");
});

test("its hours used up: it cannot go on again before the next start, and says why", () => {
  const spent = read("8.01", "17:01:00");
  assert.equal(hoursUsedUp(spent), true);
  assert.equal(dailyRefusal("The UV Lamp", spent, now("18:00:00"), clock), "The UV Lamp has had its 8 hours. It can go on again from 9:00 AM tomorrow.");
  assert.equal(dailyRefusal("The UV Lamp", spent, now("07:00:00"), clock), "The UV Lamp has had its 8 hours. It can go on again from 9:00 AM.");
  assert.equal(dailyNote(spent, true, now("17:02:00"), clock), "Hours used up, going off", "on for the minutes until the automation looks");
  assert.equal(dailyRefusal("The UV Lamp", read("7.9", "16:54:00"), now("16:54:30"), clock), null);
  assert.match(dailyRefusal("It", read("1", "10:00:00", { hours: "1.0" }), now("10:01:00"), clock) ?? "", /its 1 hour\./);
});

test("what it does every day is one sentence, also across midnight", () => {
  assert.equal(dailySpan(read("0"), clock), "9:00 AM to 5:00 PM");
  assert.equal(dailySpan(read("0", "09:00:00", { start: "20:30:00" }), clock), "8:30 PM to 4:30 AM");
  assert.equal(dailySpan(read("0", "09:00:00", { every_day: "off" }), clock), "Only by hand");
  assert.equal(dailySpan({ ...read("0"), everyDay: null }, clock), "9:00 AM to 5:00 PM", "no switch configured: it just runs");
});

test("the settings say how much is used, never more than there is", () => {
  assert.equal(usedText(read("3.34"), clock), "3 h 20 min of 8 h used since 9:00 AM");
  assert.equal(usedText(read("0.5"), clock), "30 min of 8 h used since 9:00 AM");
  assert.equal(usedText(read("2"), clock), "2 h of 8 h used since 9:00 AM");
  assert.equal(usedText(read("8.16"), clock), "8 h of 8 h used since 9:00 AM");
});
