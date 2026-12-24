/** Times of day written the way this person's Home Assistant writes them: "9:00 AM" or "09:00". */

import type { HomeAssistant } from "../types.ts";
import { MINUTES_PER_DAY } from "./curve.ts";
import { formatTime } from "./points.ts";

export type ClockText = (minutes: number) => string;

/** Home Assistant's own rule: the profile says 12 or 24 hours, or leaves it to the language (its
 * own, or with "system" the browser's). */
export function usesAmPm(hass: Pick<HomeAssistant, "locale" | "language">): boolean {
  const format = hass.locale?.time_format;
  if (format === "12") return true;
  if (format === "24") return false;
  const language = format === "system" ? undefined : (hass.locale?.language ?? hass.language);
  try {
    return new Date(2023, 0, 1, 22).toLocaleString(language).includes("10");
  } catch {
    // A language the browser does not know.
    return false;
  }
}

/** Writes minutes of the day; a time past midnight counts on into the next day. */
export function clockText(hass: Pick<HomeAssistant, "locale" | "language">): ClockText {
  const wrap = (minutes: number): number => ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (!usesAmPm(hass)) return (minutes) => formatTime(wrap(minutes));
  return (minutes) => {
    const m = wrap(minutes);
    const hours = Math.floor(m / 60);
    return `${hours % 12 || 12}:${String(m % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
  };
}
