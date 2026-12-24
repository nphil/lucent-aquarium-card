/** Leak sensors at the aquarium and the valve that fills it. A Home Assistant automation closes the
 * valve when a sensor gets wet; the card shows the sensors, the valve and that automation's switch,
 * and says in plain words what is going on. Pure. */

import type { HassEntityState, HomeAssistant } from "../types.ts";
import { entityDisplayName } from "./entity-name.ts";
import { batteryTone, readBattery, type StatusTone } from "./equipment.ts";

export type SensorState = "wet" | "dry" | "silent";

export interface LeakSensor {
  id: string;
  /** What it watches, without the words every leak sensor's name has ("Aquarium", "RO System"). */
  name: string;
  state: SensorState;
  /** Percent; null when its device has no battery sensor. */
  battery: number | null;
}

export type ValveState = "open" | "closed" | "silent";

const sensorState = (state: HassEntityState | undefined): SensorState => (state?.state === "on" ? "wet" : state?.state === "off" ? "dry" : "silent");

export const valveState = (state: HassEntityState | undefined): ValveState => (state?.state === "on" ? "open" : state?.state === "off" ? "closed" : "silent");

/** "Aquarium Leak Sensor Moisture" -> "Aquarium"; a name with nothing else in it is kept. */
export function placeOf(name: string): string {
  const place = name.replace(/\b(water|leak|flood|moisture|sensor|detector)\b/gi, " ").replace(/\s+/g, " ").trim();
  return place === "" ? name : place;
}

type HassView = Pick<HomeAssistant, "states" | "entities" | "formatEntityName">;

/** The battery sensor of the device a leak sensor belongs to. */
function batteryOf(hass: HassView, sensorId: string): number | null {
  const device = hass.entities?.[sensorId]?.device_id;
  if (!device) return null;
  const entry = Object.values(hass.entities).find((other) => other.device_id === device && other.entity_id.startsWith("sensor.") && hass.states[other.entity_id]?.attributes.device_class === "battery");
  return entry ? readBattery(hass.states[entry.entity_id]) : null;
}

export function readLeakSensors(hass: HassView, ids: readonly string[]): LeakSensor[] {
  return ids.map((id) => ({ id, name: placeOf(entityDisplayName(hass, id) ?? id), state: sensorState(hass.states[id]), battery: batteryOf(hass, id) }));
}

/** One wet sensor is a leak. A sensor that does not answer says nothing, so it only decides when
 * none of them answers. */
export function leakState(sensors: readonly LeakSensor[]): SensorState {
  if (sensors.some((sensor) => sensor.state === "wet")) return "wet";
  return sensors.some((sensor) => sensor.state === "dry") ? "dry" : "silent";
}

const names = (sensors: readonly LeakSensor[]): string => sensors.map((sensor) => sensor.name).join(" and ");

export interface LeakTile {
  label: string;
  tone: StatusTone;
  /** Only what needs a person: which one is wet, does not answer or needs a battery. */
  note: string;
  noteTone: "neutral" | "warning";
}

export function leakTile(sensors: readonly LeakSensor[]): LeakTile {
  const state = leakState(sensors);
  if (state === "wet") return { label: "Wet", tone: "danger", note: names(sensors.filter((sensor) => sensor.state === "wet")), noteTone: "warning" };
  if (state === "silent") return { label: "No answer", tone: "danger", note: "The aquarium is not protected", noteTone: "warning" };
  const silent = sensors.filter((sensor) => sensor.state === "silent");
  if (silent.length > 0) return { label: "Dry", tone: "warning", note: `${names(silent)} does not answer`, noteTone: "warning" };
  const low = sensors.filter((sensor) => sensor.battery !== null && batteryTone(sensor.battery) !== "neutral");
  return { label: "Dry", tone: "positive", note: low.map((sensor) => `${sensor.name} battery ${sensor.battery}%`).join(", "), noteTone: low.length > 0 ? "warning" : "neutral" };
}

export interface LeakPicture {
  sensors: readonly LeakSensor[];
  valve: ValveState | null;
  /** The valve's name as it reads inside a sentence ("the spigot"). */
  valveName: string;
  /** The automation that closes the valve is on; null when there is none (or it is gone). */
  guarded: boolean | null;
}

export const inSentence = (name: string): string => `the ${name.charAt(0).toLowerCase()}${name.slice(1)}`;

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What happens by itself, as one sentence in two halves. */
export function leakSentence({ sensors, valve, valveName, guarded }: LeakPicture): { label: string; value: string } {
  if (guarded === null) return { label: "If the aquarium leaks", value: "Its automation is missing" };
  if (leakState(sensors) !== "wet") return { label: "If the aquarium leaks", value: guarded ? `Close ${valveName}` : "Do nothing" };
  const label = "The aquarium leaks";
  if (valve === "closed") return { label, value: guarded ? `Keep ${valveName} closed` : `${capital(valveName)} is closed` };
  return { label, value: guarded ? `Closing ${valveName}…` : "Do nothing" };
}

export interface LeakAlarm {
  heading: string;
  message: string;
  /** Offer to close the valve here and now. */
  canClose: boolean;
}

/** The notice above everything else while there is water; null while there is none. */
export function leakAlarm({ sensors, valve, valveName, guarded }: LeakPicture): LeakAlarm | null {
  const wet = sensors.filter((sensor) => sensor.state === "wet");
  if (wet.length === 0) return null;
  const heading = `Water at the leak sensor: ${names(wet)}`;
  if (valve === null) return { heading, message: "Look at the aquarium now.", canClose: false };
  if (valve === "closed") return { heading, message: guarded ? `${capital(valveName)} is closed and stays closed until the sensor is dry.` : `${capital(valveName)} is closed.`, canClose: false };
  if (valve === "silent") return { heading, message: `${capital(valveName)} does not answer. Close it by hand now.`, canClose: true };
  return { heading, message: guarded ? `Closing ${valveName} now.` : `${capital(valveName)} is still open.`, canClose: true };
}

/** Since when a switch has been on without a break (ms since the epoch), out of the compact answer
 * of `history/history_during_period`. Home Assistant restarting or a radio gap in between is not a
 * break; null when the history ends with it off or does not say. */
export function onSince(answer: unknown, entityId: string): number | null {
  const rows = answer && typeof answer === "object" ? (answer as Record<string, unknown>)[entityId] : undefined;
  if (!Array.isArray(rows)) return null;
  let since: number | null = null;
  for (const row of rows as Array<{ s?: unknown; lu?: unknown; lc?: unknown }>) {
    const at = typeof row?.lc === "number" ? row.lc : row?.lu;
    if (row?.s === "off") since = null;
    else if (row?.s === "on" && since === null && typeof at === "number") since = at * 1000;
  }
  return since;
}
