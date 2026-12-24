/** An outlet that gets a fixed number of hours a day (the UV lamp). A Home Assistant automation does
 * the switching; the card reads the same helpers, says what will happen and changes them. Pure.
 *
 * The automation's rule: every day it switches the outlet on at the start time, and it switches it
 * off once it has been on for its hours, counted since its last start time. Switching by hand works
 * at any time: off stays off until the next start, on lasts until the hours are used up. */

import type { DailyHoursConfig, HassEntityState } from "../types.ts";
import { minutesOfDay } from "./clock.ts";
import type { ClockText } from "./clock-text.ts";
import { MINUTES_PER_DAY } from "./curve.ts";
import { parseTime } from "./points.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export interface DailyHours {
  /** It starts by itself every day; null when there is no such switch. */
  everyDay: boolean | null;
  /** Start time, minutes of the day. */
  start: number;
  hours: number;
  /** What the hours can be set to. */
  min: number;
  max: number;
  /** Hours it was on since its last start time; null when the counter has no reading. */
  used: number | null;
  /** When `used` was counted (ms since the epoch). */
  countedMs: number | null;
}

/** What "now" is, in Home Assistant's time zone. */
export interface Now {
  ms: number;
  minutes: number;
  timeZone?: string;
}

export function nowIn(timeZone: string | undefined, ms = Date.now()): Now {
  return { ms, minutes: minutesOfDay(new Date(ms), timeZone), ...(timeZone ? { timeZone } : {}) };
}

function number(value: unknown): number | null {
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** The outlet's daily hours; null while Home Assistant does not know the start time or the hours. */
export function readDailyHours(states: Record<string, HassEntityState>, config: DailyHoursConfig): DailyHours | null {
  const hoursState = states[config.hours];
  const start = parseTime(states[config.start]?.state ?? "");
  const hours = number(hoursState?.state);
  if (start === null || hours === null) return null;
  const usedState = states[config.used];
  const used = number(usedState?.state);
  const counted = Date.parse(usedState?.last_updated ?? "");
  const everyDay = config.every_day ? states[config.every_day]?.state : undefined;
  return {
    everyDay: everyDay === "on" ? true : everyDay === "off" ? false : null,
    start,
    hours,
    min: number(hoursState?.attributes.min) ?? 1,
    max: number(hoursState?.attributes.max) ?? 24,
    used,
    countedMs: used !== null && Number.isFinite(counted) ? counted : null,
  };
}

export function hoursUsedUp(daily: DailyHours): boolean {
  return daily.used !== null && daily.used >= daily.hours;
}

/** When it goes off by itself if nobody touches it (ms since the epoch); null when that is not
 * known. If it is still on at the next start time, the count begins again there. */
export function offAt(daily: DailyHours, now: Now): number | null {
  if (daily.used === null || daily.countedMs === null) return null;
  const end = daily.countedMs + (daily.hours - daily.used) * HOUR_MS;
  const wait = (daily.start - now.minutes + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY;
  const nextStart = Math.floor(now.ms / MINUTE_MS) * MINUTE_MS + wait * MINUTE_MS;
  return end > nextStart ? nextStart + daily.hours * HOUR_MS : end;
}

const nextStartText = (daily: DailyHours, now: Now, clock: ClockText): string => `${clock(daily.start)}${daily.start > now.minutes ? "" : " tomorrow"}`;

/** The line under the outlet: until when it is on, or when it comes on next. */
export function dailyNote(daily: DailyHours, on: boolean, now: Now, clock: ClockText): string {
  if (on) {
    const end = offAt(daily, now);
    if (end === null) return "";
    // The nearest minute: a count that began a second after 9:00 still ends at 5:00.
    return end <= now.ms ? "Hours used up, going off" : `Until ${clock(minutesOfDay(new Date(end + MINUTE_MS / 2), now.timeZone))}`;
  }
  return daily.everyDay === false ? "Only by hand" : `Next: ${nextStartText(daily, now, clock)}`;
}

/** What it does by itself, as the second half of a sentence ("UV lamp every day: ..."). */
export function dailySpan(daily: DailyHours, clock: ClockText): string {
  return daily.everyDay === false ? "Only by hand" : `${clock(daily.start)} to ${clock(daily.start + daily.hours * 60)}`;
}

const hoursText = (hours: number): string => `${Math.round(hours * 10) / 10} ${hours === 1 ? "hour" : "hours"}`;

/** Why it cannot be switched on now; null when it can. */
export function dailyRefusal(name: string, daily: DailyHours, now: Now, clock: ClockText): string | null {
  if (!hoursUsedUp(daily)) return null;
  return `${name} has had its ${hoursText(daily.hours)}. It can go on again from ${nextStartText(daily, now, clock)}.`;
}

/** How much of its hours is used, for the settings: "3 h 20 min of 8 h used since 9:00 AM". */
export function usedText(daily: DailyHours, clock: ClockText): string {
  if (daily.used === null) return "";
  const minutes = Math.min(Math.floor(daily.used * 60), Math.round(daily.hours * 60));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const spent = hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  return `${spent} of ${Math.round(daily.hours * 10) / 10} h used since ${clock(daily.start)}`;
}
