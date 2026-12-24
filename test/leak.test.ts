import { test } from "node:test";
import assert from "node:assert/strict";
import { inSentence, leakAlarm, leakSentence, leakState, leakTile, onSince, placeOf, readLeakSensors, valveState, type LeakPicture, type LeakSensor } from "../src/lib/leak.ts";
import type { EntityRegistryEntry, HassEntityState } from "../src/types.ts";

const sensor = (name: string, state: LeakSensor["state"], battery: number | null = 100): LeakSensor => ({ id: `binary_sensor.${name.toLowerCase()}`, name, state, battery });
const picture = (more: Partial<LeakPicture> = {}): LeakPicture => ({ sensors: [sensor("Aquarium", "dry"), sensor("RO System", "dry")], valve: "closed", valveName: "the spigot", guarded: true, ...more });
const WET = [sensor("Aquarium", "wet"), sensor("RO System", "dry")];

test("a sensor's name is the place it watches", () => {
  assert.equal(placeOf("Aquarium Leak Sensor Moisture"), "Aquarium");
  assert.equal(placeOf("RO System Leak Sensor Moisture"), "RO System");
  assert.equal(placeOf("Leak Sensor"), "Leak Sensor", "with nothing else in it the name stays");
  assert.equal(inSentence("Spigot"), "the spigot");
});

test("the sensors come with their own device's battery", () => {
  const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}): HassEntityState => ({ entity_id, state: value, attributes, last_changed: "", last_updated: "" });
  const entry = (entity_id: string, device_id: string): EntityRegistryEntry => ({ entity_id, device_id });
  const hass = {
    states: {
      "binary_sensor.a": state("binary_sensor.a", "off", { friendly_name: "Aquarium Leak Sensor Moisture" }),
      "sensor.a_battery": state("sensor.a_battery", "100", { device_class: "battery" }),
      "binary_sensor.b": state("binary_sensor.b", "unavailable", { friendly_name: "RO System Leak Sensor Moisture" }),
      "sensor.b_signal": state("sensor.b_signal", "80"),
      "sensor.b_battery": state("sensor.b_battery", "14", { device_class: "battery" }),
    },
    entities: Object.fromEntries([entry("binary_sensor.a", "1"), entry("sensor.a_battery", "1"), entry("binary_sensor.b", "2"), entry("sensor.b_signal", "2"), entry("sensor.b_battery", "2")].map((item) => [item.entity_id, item])),
  };
  assert.deepEqual(readLeakSensors(hass, ["binary_sensor.a", "binary_sensor.b", "binary_sensor.gone"]), [
    { id: "binary_sensor.a", name: "Aquarium", state: "dry", battery: 100 },
    { id: "binary_sensor.b", name: "RO System", state: "silent", battery: 14 },
    { id: "binary_sensor.gone", name: "binary_sensor.gone", state: "silent", battery: null },
  ]);
});

test("one wet sensor is a leak; a silent one only counts when none answers", () => {
  assert.equal(leakState(WET), "wet");
  assert.equal(leakState([sensor("Aquarium", "silent"), sensor("RO System", "wet")]), "wet");
  assert.equal(leakState([sensor("Aquarium", "dry"), sensor("RO System", "silent")]), "dry");
  assert.equal(leakState([sensor("Aquarium", "silent"), sensor("RO System", "silent")]), "silent");
  assert.equal(leakState([]), "silent");
});

test("the tile is quiet while all is well and names what needs a person", () => {
  assert.deepEqual(leakTile([sensor("Aquarium", "dry"), sensor("RO System", "dry", null)]), { label: "Dry", tone: "positive", note: "", noteTone: "neutral" });
  assert.deepEqual(leakTile([sensor("Aquarium", "dry"), sensor("RO System", "dry", 14)]), { label: "Dry", tone: "positive", note: "RO System battery 14%", noteTone: "warning" });
  assert.deepEqual(leakTile([sensor("Aquarium", "silent"), sensor("RO System", "dry", 14)]), { label: "Dry", tone: "warning", note: "Aquarium does not answer", noteTone: "warning" });
  assert.deepEqual(leakTile(WET), { label: "Wet", tone: "danger", note: "Aquarium", noteTone: "warning" });
  assert.equal(leakTile([sensor("Aquarium", "silent")]).label, "No answer");
});

test("the sentence says what will happen, what is happening, or that nothing will", () => {
  assert.deepEqual(leakSentence(picture()), { label: "If the aquarium leaks", value: "Close the spigot" });
  assert.deepEqual(leakSentence(picture({ guarded: false })), { label: "If the aquarium leaks", value: "Do nothing" });
  assert.deepEqual(leakSentence(picture({ guarded: null })), { label: "If the aquarium leaks", value: "Its automation is missing" });
  assert.deepEqual(leakSentence(picture({ sensors: WET, valve: "open" })), { label: "The aquarium leaks", value: "Closing the spigot…" });
  assert.deepEqual(leakSentence(picture({ sensors: WET })), { label: "The aquarium leaks", value: "Keep the spigot closed" });
  assert.deepEqual(leakSentence(picture({ sensors: WET, guarded: false })), { label: "The aquarium leaks", value: "The spigot is closed" });
});

test("with water there is a notice that says where, and offers to close an open valve", () => {
  assert.equal(leakAlarm(picture()), null);
  assert.deepEqual(leakAlarm(picture({ sensors: WET })), { heading: "Water at the leak sensor: Aquarium", message: "The spigot is closed and stays closed until the sensor is dry.", canClose: false });
  assert.deepEqual(leakAlarm(picture({ sensors: WET, valve: "open", guarded: false })), { heading: "Water at the leak sensor: Aquarium", message: "The spigot is still open.", canClose: true });
  assert.equal(leakAlarm(picture({ sensors: WET, valve: "silent" }))?.message, "The spigot does not answer. Close it by hand now.");
  assert.equal(leakAlarm(picture({ sensors: [sensor("Aquarium", "wet"), sensor("RO System", "wet")], valve: null }))?.heading, "Water at the leak sensor: Aquarium and RO System");
});

test("a valve reads open, closed or not at all", () => {
  const state = (value: string): HassEntityState => ({ entity_id: "switch.v", state: value, attributes: {}, last_changed: "", last_updated: "" });
  assert.equal(valveState(state("on")), "open");
  assert.equal(valveState(state("off")), "closed");
  assert.equal(valveState(state("unavailable")), "silent");
  assert.equal(valveState(undefined), "silent");
});

test("a restart in the middle does not make the valve look freshly opened", () => {
  const rows = [
    { s: "off", lu: 1000 },
    { s: "on", lu: 2000 },
    { s: "unavailable", lu: 2300 },
    { s: "unknown", lu: 2310 },
    { s: "on", lu: 2330 },
  ];
  assert.equal(onSince({ "switch.v": rows }, "switch.v"), 2_000_000);
  assert.equal(onSince({ "switch.v": [...rows, { s: "off", lu: 2400 }] }, "switch.v"), null);
  assert.equal(onSince({ "switch.v": [...rows, { s: "off", lu: 2400 }, { s: "on", lu: 2500, lc: 2450 }] }, "switch.v"), 2_450_000);
  assert.equal(onSince({}, "switch.v"), null);
  assert.equal(onSince(null, "switch.v"), null);
});
