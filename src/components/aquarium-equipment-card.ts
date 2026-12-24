import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { ProgramPlan, reloadDue } from "../adapters/fluval-program-plan.ts";
import { describeRunning, readProgramState, type ProgramState } from "../adapters/fluval-programs.ts";
import type { HassRef } from "../adapters/types.ts";
import { minutesOfDay } from "../lib/clock.ts";
import { clockText } from "../lib/clock-text.ts";
import { dailyNote, dailyRefusal, dailySpan, nowIn, readDailyHours, usedText, type DailyHours } from "../lib/daily-hours.ts";
import {
  ROLE_INFO,
  STALE_READING_MS,
  batteryTone,
  co2Note,
  describeAge,
  describeVerdict,
  downsample,
  formatWatts,
  judgeTemperature,
  normaliseRole,
  offCost,
  onCost,
  outletStatus,
  outletWatts,
  parseHistory,
  readBand,
  readBattery,
  readTemperature,
  readWatts,
  shortNames,
  totalWatts,
  wattsToShow,
  type Co2Note,
  type HistoryPoint,
  type OutletStatus,
} from "../lib/equipment.ts";
import { equipmentConfigError } from "../lib/equipment-config.ts";
import { describeError } from "../lib/errors.ts";
import { icon } from "../lib/icons.ts";
import { inSentence, leakAlarm, leakSentence, leakState, leakTile, onSince, readLeakSensors, valveState, type LeakPicture } from "../lib/leak.ts";
import { OptimisticStore } from "../lib/optimistic.ts";
import { formatTime } from "../lib/points.ts";
import { realScheduler } from "../lib/throttle.ts";
import { CONTROL_CSS, TOKENS_CSS } from "../styles/tokens.ts";
import type { EquipmentCardConfig, EquipmentOutletConfig, HomeAssistant, OutletRole } from "../types.ts";
import type { DailyChange } from "./aquarium-daily-panel.ts";
import type { HistoryState } from "./aquarium-water-hero.ts";
import type { LuToast, ToastRequest } from "./aq-toast.ts";
import "./aq-chip.ts";
import "./aq-notice.ts";
import "./aq-pill-button.ts";
import "./aq-toast.ts";
import "./aquarium-auto-row.ts";
import "./aquarium-confirm-action.ts";
import "./aquarium-daily-panel.ts";
import "./aquarium-equipment-editor.ts";
import "./aquarium-leak-panel.ts";
import "./aquarium-outlet-tile.ts";
import "./aquarium-sheet.ts";
import "./aquarium-water-hero.ts";
import { entityDisplayName } from "../lib/entity-name.ts";

const DAY_MS = 86_400_000;
/** The minute tick keeps ages ("3 min ago") and the CO2 window current. */
const CLOCK_MS = 60_000;
/** History older than this is fetched again on the next tick. */
const HISTORY_MAX_AGE_MS = 10 * 60_000;
/** After a failed fetch the next try comes this soon. */
const HISTORY_RETRY_MS = 60_000;
/** A switch command not echoed by its state within this long is given up on. */
const PENDING_MS = 8000;
/** A changed number is sent this long after the last press, so ten presses are one command. */
const SETTLE_MS = 600;
const HISTORY_BUCKETS = 96;

interface HistoryData {
  state: HistoryState;
  points: HistoryPoint[];
}

/** Everything the card knows about one outlet, worked out from the configuration and the states. */
interface OutletView {
  config: EquipmentOutletConfig;
  id: string;
  name: string;
  role: OutletRole;
  critical: boolean;
  state: string | undefined;
  watts: number | null;
  /** Shown as on: the switch's state, or what was just asked for while that is on its way. */
  on: boolean;
  pending: "on" | "off" | "";
  status: OutletStatus;
  note: Co2Note | null;
  /** Its hours a day, when it has them. */
  daily: DailyHours | null;
}

/** The sheet that is open: the hours of one outlet, or the leak sensors. */
type OpenSheet = { kind: "daily"; id: string } | { kind: "leak" };

/** The aquarium's equipment: the water temperature (with its comfortable range and the last day)
 * and one tile per switched outlet showing what it is doing and what it draws. Tapping a tile
 * switches it; switching off something the fish depend on, or the light's power, takes a hold.
 * The CO2 outlet says what the lighting-program automation allows it to do. An outlet with daily
 * hours (the UV lamp) and the leak sensors with their valve each add one sentence with a switch:
 * what Home Assistant does by itself.
 *
 * It is written against plain entities (switches, power sensors, a temperature sensor), so it
 * needs no integration of its own. The program settings are optional: with them the CO2 tile knows
 * the running program's window (administrators only can read it). */
export class AquariumEquipmentCard extends LitElement {
  static properties = {
    hass: { attribute: false },
    _config: { state: true },
    _history: { state: true },
    _confirm: { state: true },
    _sheet: { state: true },
    _openSince: { state: true },
    _inView: { state: true },
  };

  declare hass: HomeAssistant;
  declare _config: EquipmentCardConfig | undefined;
  declare _history: HistoryData;
  /** The outlet a hold is being asked for, and what for; or null. */
  declare _confirm: { id: string; on: boolean } | null;
  declare _sheet: OpenSheet | null;
  /** Since when the leak block's valve is open (ms); null while it is closed or not known. */
  declare _openSince: number | null;
  declare _inView: boolean;

  private readonly _ref: { current: HomeAssistant } = { current: undefined as unknown as HomeAssistant };
  private readonly _pending = new OptimisticStore<string, boolean>(PENDING_MS, realScheduler);
  /** Numbers just set (a start time in minutes, hours), by entity. */
  private readonly _numbers = new OptimisticStore<string, number>(PENDING_MS, realScheduler);
  private readonly _settling = new Map<string, number>();
  private _plan: ProgramPlan | null = null;
  private _planKey = "";
  private _observer: IntersectionObserver | undefined;
  private _clock: number | undefined;
  private _expiry: number | undefined;
  private _historyKey = "";
  private _historyAt = 0;
  private _historyRunning = false;

  constructor() {
    super();
    this._history = { state: "loading", points: [] };
    this._confirm = null;
    this._sheet = null;
    this._openSince = null;
    this._inView = true;
  }

  // ---- Lovelace card API ----

  setConfig(config: EquipmentCardConfig): void {
    const problem = equipmentConfigError(config);
    if (problem) throw new Error(`Aquarium equipment card: ${problem}`);
    this._config = { ...config, outlets: [...(config.outlets ?? [])] };
    this._confirm = null;
    this._sheet = null;
  }

  getCardSize(): number {
    return 10;
  }

  getGridOptions(): { columns: number; min_columns: number } {
    return { columns: 12, min_columns: 6 };
  }

  static getStubConfig(): EquipmentCardConfig {
    return { type: "custom:aquarium-equipment-card", outlets: [] };
  }

  static getConfigElement(): HTMLElement {
    return document.createElement("aquarium-equipment-editor");
  }

  // ---- lifecycle ----

  connectedCallback(): void {
    super.connectedCallback();
    if (typeof IntersectionObserver !== "undefined") {
      this._observer = new IntersectionObserver((entries) => {
        this._inView = entries.some((entry) => entry.isIntersecting);
      });
      this._observer.observe(this);
    }
    document.addEventListener("visibilitychange", this._onVisibility);
    this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._observer?.disconnect();
    this._observer = undefined;
    document.removeEventListener("visibilitychange", this._onVisibility);
    window.clearInterval(this._clock);
    window.clearTimeout(this._expiry);
    this._clock = undefined;
    this._expiry = undefined;
    this._plan?.dispose();
    this._plan = null;
    this._planKey = "";
    this._historyKey = "";
  }

  private _onVisibility = (): void => {
    this.requestUpdate();
  };

  private _watchedIds(): string[] {
    const config = this._config;
    if (!config) return [];
    const ids: string[] = [];
    if (config.temperature) ids.push(config.temperature.entity, ...(config.temperature.battery ? [config.temperature.battery] : []));
    for (const outlet of config.outlets ?? []) ids.push(outlet.switch, ...(outlet.power ? [outlet.power] : []), ...(outlet.daily ? Object.values(outlet.daily) : []));
    if (config.program) ids.push(config.program.select, ...(config.program.started ? [config.program.started] : []));
    if (config.leak) ids.push(...config.leak.sensors, ...(config.leak.valve ? [config.leak.valve] : []), ...(config.leak.automation ? [config.leak.automation] : []));
    return ids;
  }

  /** Home Assistant hands over a new `hass` on every state change anywhere; only re-render for
   * the entities this card shows (plus theme, language and registry changes). */
  protected shouldUpdate(changed: PropertyValues<this>): boolean {
    if (changed.size !== 1 || !changed.has("hass")) return true;
    const previous = changed.get("hass");
    if (!previous || !this.hass) return true;
    if (previous.entities !== this.hass.entities || previous.language !== this.hass.language || previous.user !== this.hass.user) return true;
    if (previous.themes?.darkMode !== this.hass.themes?.darkMode) return true;
    return this._watchedIds().some((id) => previous.states[id] !== this.hass.states[id]);
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (!this.hass || !this._config) return;
    this._ref.current = this.hass;
    this._followValve(changed.get("hass"));
    const program = this._config.program;
    const key = program && program.select && program.automation ? `${program.select}|${program.automation}` : "";
    if (key !== this._planKey) {
      this._plan?.dispose();
      this._plan = key && program ? new ProgramPlan(this._ref, { select: program.select, automation: program.automation, ...(program.started ? { started: program.started } : {}) }, () => this.requestUpdate()) : null;
      this._planKey = key;
    }
  }

  protected updated(): void {
    this._syncClock();
    const plan = this._plan;
    if (plan && this._inView && !document.hidden && reloadDue(plan, Date.now())) void plan.load(plan.status !== "idle");
    const entity = this._config?.temperature?.entity;
    const valve = this._config?.leak?.valve;
    const key = [entity, valve].filter((id) => id !== undefined).join("|");
    if (key !== "" && this.hass && (key !== this._historyKey || Date.now() - this._historyAt > HISTORY_MAX_AGE_MS) && !this._historyRunning && this._inView && !document.hidden) {
      void this._loadHistory(key, entity, valve);
    }
  }

  /** Seen opening, the valve's own time is exact; the history covers what happened before the page
   * was open, and Home Assistant restarting meanwhile. */
  private _followValve(before: HomeAssistant | undefined): void {
    const id = this._config?.leak?.valve;
    const state = id ? this.hass.states[id] : undefined;
    if (!id || !state || state.state === "off") this._openSince = null;
    else if (state.state === "on" && this._openSince === null && before?.states[id]?.state === "off") this._openSince = Date.parse(state.last_changed) || null;
  }

  private _syncClock(): void {
    const needed = this._inView && !document.hidden && this._config !== undefined;
    if (needed && this._clock === undefined) this._clock = window.setInterval(() => this.requestUpdate(), CLOCK_MS);
    if (!needed && this._clock !== undefined) {
      window.clearInterval(this._clock);
      this._clock = undefined;
    }
  }

  // ---- history ----

  private async _loadHistory(key: string, entity: string | undefined, valve: string | undefined): Promise<void> {
    this._historyRunning = true;
    if (key !== this._historyKey) this._history = { state: "loading", points: [] };
    this._historyKey = key;
    const end = Date.now();
    const start = end - DAY_MS;
    try {
      const answer = await this._ref.current.callWS<unknown>({
        type: "history/history_during_period",
        start_time: new Date(start).toISOString(),
        end_time: new Date(end).toISOString(),
        entity_ids: key.split("|"),
        include_start_time_state: true,
        significant_changes_only: false,
        minimal_response: true,
        no_attributes: true,
      });
      if (key !== this._historyKey) return;
      const points = entity ? downsample(parseHistory(answer, entity), start, end, HISTORY_BUCKETS) : [];
      this._history = { state: points.length > 0 ? "ready" : "empty", points };
      if (valve && this.hass.states[valve]?.state !== "off") this._openSince = onSince(answer, valve) ?? this._openSince;
      this._historyAt = Date.now();
    } catch {
      if (key === this._historyKey) this._history = { state: this._history.points.length > 0 ? this._history.state : "error", points: this._history.points };
      this._historyAt = Date.now() - HISTORY_MAX_AGE_MS + HISTORY_RETRY_MS;
    } finally {
      this._historyRunning = false;
    }
  }

  // ---- intents ----

  private _toast(request: ToastRequest): void {
    this.renderRoot.querySelector<LuToast>("aq-toast")?.enqueue(request);
  }

  private _onToast = (event: CustomEvent<ToastRequest>): void => {
    event.stopPropagation();
    if (event.detail && typeof event.detail.message === "string") this._toast(event.detail);
  };

  private _switch(view: OutletView, on: boolean): Promise<void> {
    return this._turn(view.id, on, `Couldn't ${view.role === "valve" ? (on ? "open" : "close") : on ? "switch on" : "switch off"} ${view.name}.`);
  }

  /** Switch an entity (outlet, helper or automation) and show the new state until it is confirmed. */
  private async _turn(id: string, on: boolean, failed: string): Promise<void> {
    this._pending.set(id, on);
    this._armExpiry();
    this.requestUpdate();
    try {
      await this._ref.current.callService(id.split(".")[0] ?? "switch", on ? "turn_on" : "turn_off", {}, { entity_id: id }, false);
    } catch (error) {
      this._pending.delete(id);
      this.requestUpdate();
      this._toast({ message: describeError(error, failed), kind: "error" });
    }
  }

  /** Set a number helper: shown at once, sent when the presses have settled. */
  private _setNumber(id: string, value: number, service: string, data: Record<string, unknown>): void {
    this._numbers.set(id, value);
    this._armExpiry();
    this.requestUpdate();
    window.clearTimeout(this._settling.get(id));
    this._settling.set(id, window.setTimeout(() => {
      this._settling.delete(id);
      this._ref.current.callService(id.split(".")[0] ?? "input_number", service, data, { entity_id: id }, false).catch((error: unknown) => {
        this._numbers.delete(id);
        this.requestUpdate();
        this._toast({ message: describeError(error, "Home Assistant did not take the change."), kind: "error" });
      });
    }, SETTLE_MS));
  }

  private _changeDaily(view: OutletView, change: DailyChange): void {
    const daily = view.config.daily;
    if (!daily) return;
    if (change.key === "on") {
      if (change.value !== view.on) this._press(view);
    } else if (change.key === "everyDay") {
      if (daily.every_day) void this._turn(daily.every_day, change.value, "Home Assistant did not take the change.");
    } else if (change.key === "start") {
      this._setNumber(daily.start, change.value, "set_datetime", { time: `${formatTime(change.value)}:00` });
    } else {
      this._setNumber(daily.hours, change.value, "set_value", { value: change.value });
    }
  }

  private _guard = (event: CustomEvent<{ checked: boolean }>): void => {
    const automation = this._config?.leak?.automation;
    if (automation) void this._turn(automation, event.detail.checked, "Home Assistant did not take the change.");
  };

  /** A pending switch that Home Assistant never echoes is dropped after a while: redraw then. */
  private _armExpiry(): void {
    window.clearTimeout(this._expiry);
    this._expiry = window.setTimeout(() => {
      this._pending.prune();
      this._numbers.prune();
      this.requestUpdate();
    }, PENDING_MS + 100);
  }

  private _press(view: OutletView): void {
    if (view.state === undefined || view.state === "unavailable" || view.state === "unknown") {
      this._toast({ message: `${view.name} is unavailable: Home Assistant can't reach it right now.`, kind: "error" });
      return;
    }
    if (view.pending !== "") return;
    const on = !view.on;
    const refusal = on ? this._refusal(view) : null;
    if (refusal) this._toast({ message: refusal });
    else if (on ? onCost(view.role) : offCost(view.role, view.critical)) this._confirm = { id: view.id, on };
    else void this._switch(view, on);
  }

  /** Why something cannot be switched on now: Home Assistant would switch it off again. */
  private _refusal(view: OutletView): string | null {
    if (view.daily) return dailyRefusal(`The ${view.name}`, view.daily, nowIn(this._timeZone()), clockText(this.hass));
    const leak = view.id === this._config?.leak?.valve ? this._leak() : null;
    if (leak?.guarded && leakState(leak.sensors) === "wet") return `There is water at the leak sensor, so ${leak.valveName} stays closed. Dry the sensor first.`;
    return null;
  }

  private _confirmed = (): void => {
    const confirm = this._confirm;
    this._confirm = null;
    const view = confirm ? this._allViews().find((candidate) => candidate.id === confirm.id) : undefined;
    if (confirm && view) void this._switch(view, confirm.on);
  };

  // ---- what to show ----

  private _timeZone(): string | undefined {
    return this.hass?.config?.time_zone ?? this.hass?.locale?.time_zone;
  }

  private _programState(): ProgramState | null {
    const program = this._config?.program;
    return program && this.hass ? readProgramState(this.hass.states, { select: program.select, automation: program.automation, ...(program.started ? { started: program.started } : {}) }, this._timeZone()) : null;
  }

  private _views(): OutletView[] {
    const config = this._config;
    const hass = this.hass;
    if (!config || !hass) return [];
    const outlets = config.outlets ?? [];
    const states = hass.states;
    const automatic = outlets.map((outlet) => {
      const role = normaliseRole(outlet.role);
      return entityDisplayName(hass, outlet.switch) ?? ROLE_INFO[role].title;
    });
    // Words every name starts with ("Aquarium ...") are dropped, but only from names nobody wrote.
    const unnamed = outlets.map((outlet, index) => (outlet.name ? null : index)).filter((index): index is number => index !== null);
    const shortened = shortNames(unnamed.map((index) => automatic[index] ?? ""));
    const program = this._programState();
    const active = program?.active ?? null;
    const entry = active ? this._plan?.data?.entries.get(active) : undefined;
    const window = entry?.ok ? { enabled: entry.program.co2Enabled, start: entry.program.co2Start, end: entry.program.co2End } : null;
    const nowMinutes = minutesOfDay(new Date(), this._timeZone());
    const lampIndex = outlets.findIndex((outlet) => normaliseRole(outlet.role) === "light" && outlet.power !== undefined);
    const lamp = lampIndex >= 0 ? readWatts(states[outlets[lampIndex]!.power as string]) : null;
    const light = { checkFrom: entry?.ok ? entry.program.lightCheck : null, watts: lamp };
    const clock = clockText(hass);
    const now = nowIn(this._timeZone());

    return outlets.map((outlet, index) => {
      const role = normaliseRole(outlet.role);
      const critical = outlet.critical === true;
      const state = states[outlet.switch]?.state;
      const watts = outlet.power ? outletWatts(states[outlet.switch], states[outlet.power], Date.now()) : null;
      const serverOn = state === "on";
      const on = this._pending.get(outlet.switch, serverOn);
      const pending = this._pending.peek(outlet.switch);
      const named = outlet.name ?? shortened[unnamed.indexOf(index)] ?? automatic[index] ?? ROLE_INFO[role].title;
      const guarded = outlet.guard === "program";
      const daily = this._daily(outlet);
      return {
        config: outlet,
        id: outlet.switch,
        name: named,
        role,
        critical,
        state,
        watts,
        on,
        pending: pending === undefined ? "" : pending ? "on" : "off",
        status: outletStatus({ role, critical, state, watts }),
        note: guarded ? co2Note({ window, programName: active, nowMinutes, on: serverOn, light, clock }) : daily ? { text: dailyNote(daily, serverOn, now, clock), tone: "neutral" } : null,
        daily,
      } satisfies OutletView;
    });
  }

  /** An outlet's hours a day, with what was just changed already in it. */
  private _daily(outlet: EquipmentOutletConfig): DailyHours | null {
    const config = outlet.daily;
    const daily = config ? readDailyHours(this.hass.states, config) : null;
    if (!config || !daily) return null;
    return {
      ...daily,
      everyDay: config.every_day && daily.everyDay !== null ? this._pending.get(config.every_day, daily.everyDay) : daily.everyDay,
      start: this._numbers.get(config.start, daily.start),
      hours: this._numbers.get(config.hours, daily.hours),
    };
  }

  /** The leak sensors, their valve and the automation between them; null without a leak block. */
  private _leak(): LeakPicture | null {
    const leak = this._config?.leak;
    const hass = this.hass;
    if (!leak || !hass) return null;
    const automation = leak.automation ? hass.states[leak.automation]?.state : undefined;
    return {
      sensors: readLeakSensors(hass, leak.sensors),
      valve: leak.valve ? valveState(hass.states[leak.valve]) : null,
      valveName: inSentence((leak.valve ? entityDisplayName(hass, leak.valve) : undefined) ?? "valve"),
      guarded: leak.automation && (automation === "on" || automation === "off") ? this._pending.get(leak.automation, automation === "on") : null,
    };
  }

  /** The valve that fills the aquarium, as one more tile. */
  private _valveView(): OutletView | null {
    const id = this._config?.leak?.valve;
    if (!id || !this.hass) return null;
    const state = this.hass.states[id]?.state;
    // `get` first: it lets go of a command the valve has confirmed, so `peek` only sees open ones.
    const on = this._pending.get(id, state === "on");
    const pending = this._pending.peek(id);
    const since = this._openSince;
    const zone = this._timeZone();
    return {
      config: { switch: id, role: "valve" },
      id,
      name: entityDisplayName(this.hass, id) ?? ROLE_INFO.valve.title,
      role: "valve",
      critical: false,
      state,
      watts: null,
      on,
      pending: pending === undefined ? "" : pending ? "on" : "off",
      status: outletStatus({ role: "valve", critical: false, state, watts: null }),
      note: state === "on" && since !== null ? { text: Date.now() - since > DAY_MS - CLOCK_MS ? "For a day or longer" : `Since ${clockText(this.hass)(minutesOfDay(new Date(since), zone))}`, tone: "neutral" } : null,
      daily: null,
    };
  }

  private _allViews(): OutletView[] {
    const valve = this._valveView();
    return valve ? [...this._views(), valve] : this._views();
  }

  // ---- render ----

  private _renderWater(): TemplateResult | typeof nothing {
    const config = this._config?.temperature;
    if (!config || !this.hass) return nothing;
    const states = this.hass.states;
    const reading = readTemperature(states[config.entity]);
    const band = readBand(config.min, config.max);
    const now = Date.now();
    const verdict = reading && band ? judgeTemperature(reading.value, band) : null;
    const age = reading?.updatedMs != null ? now - reading.updatedMs : null;
    const stale = age !== null && age > STALE_READING_MS;
    const battery = config.battery ? readBattery(states[config.battery]) : null;
    const missing = states[config.entity] === undefined ? `Home Assistant has no ${config.entity}.` : "The thermometer is unavailable, so the water temperature is unknown.";

    const start = now - DAY_MS;
    const recent = this._history.points.filter((point) => point.t >= start);
    const live: HistoryPoint[] = reading && (recent.length === 0 || now - recent[recent.length - 1]!.t > 60_000) ? [...recent, { t: now, v: reading.value }] : recent;
    const values = live.map((point) => point.v);
    const unit = reading?.unit ?? "";
    const historyLabel = values.length > 0 ? `Last 24 hours: ${Math.min(...values).toFixed(1)} to ${Math.max(...values).toFixed(1)}${unit}` : "No readings from the last 24 hours";
    const historyState: HistoryState = this._history.state;

    return html`<aquarium-water-hero
      .value=${reading?.value ?? null}
      .unit=${unit}
      .band=${band}
      .verdict=${reading && band && verdict ? describeVerdict(verdict, band, unit) : ""}
      tone=${reading ? (verdict?.tone ?? "neutral") : "warning"}
      .problem=${reading ? "" : missing}
      .age=${age === null ? "" : stale ? `Last reading ${describeAge(age)}. Check the thermometer.` : `Updated ${describeAge(age)}`}
      ?stale=${stale}
      .battery=${battery}
      battery-tone=${battery === null ? "neutral" : batteryTone(battery)}
      .history=${live}
      .historyStart=${start}
      .historyEnd=${now}
      history-state=${historyState}
      .historyLabel=${historyLabel}
    ></aquarium-water-hero>`;
  }

  private _renderTile(view: OutletView): TemplateResult {
    const noPowerReading = view.config.power !== undefined && view.watts === null && view.state !== undefined && view.state !== "unavailable" && view.state !== "unknown";
    const note = view.note?.text ?? (noPowerReading ? "No power reading" : "");
    const shown = wattsToShow(view.on, view.watts);
    return html`<aquarium-outlet-tile
      .icon=${ROLE_INFO[view.role].icon}
      .name=${view.name}
      ?on=${view.on}
      ?unavailable=${view.state === undefined || view.state === "unavailable" || view.state === "unknown"}
      .pending=${view.pending}
      .busyLabel=${view.role === "valve" ? (view.pending === "on" ? "Opening…" : "Closing…") : ""}
      .statusLabel=${view.status.label}
      .statusTone=${view.status.tone}
      .detail=${view.status.detail ?? ""}
      .watts=${shown === null ? "" : formatWatts(shown)}
      .note=${note}
      .noteTone=${view.note?.tone ?? "neutral"}
      @outlet-press=${() => this._press(view)}
    ></aquarium-outlet-tile>`;
  }

  private _renderLeakTile(leak: LeakPicture): TemplateResult {
    const state = leakState(leak.sensors);
    const tile = leakTile(leak.sensors);
    return html`<aquarium-outlet-tile
      details
      .icon=${state === "dry" ? "waterCheck" : "waterAlert"}
      .name=${leak.sensors.length > 1 ? "Leak sensors" : "Leak sensor"}
      ?on=${state === "dry"}
      ?unavailable=${state === "silent"}
      ?alarm=${state === "wet"}
      .statusLabel=${tile.label}
      .statusTone=${tile.tone}
      .note=${tile.note}
      .noteTone=${tile.noteTone}
      @outlet-press=${() => (this._sheet = { kind: "leak" })}
    ></aquarium-outlet-tile>`;
  }

  /** What Home Assistant does by itself: one sentence with a switch for each. */
  private _renderAutomatic(views: readonly OutletView[], leak: LeakPicture | null): TemplateResult | typeof nothing {
    const daily = views.filter((view) => view.daily !== null);
    const guard = this._config?.leak?.automation ? leak : null;
    if (daily.length === 0 && !guard) return nothing;
    const clock = clockText(this.hass);
    const sentence = guard ? leakSentence(guard) : null;
    return html`<div class="automatic" role="group" aria-label="By itself">
      ${daily.map((view) => html`<aquarium-auto-row
        .icon=${"calendarSync"}
        .label=${`${view.name} every day`}
        .value=${dailySpan(view.daily!, clock)}
        .switchLabel=${`${view.name} every day`}
        .checked=${view.daily!.everyDay}
        @open-details=${() => (this._sheet = { kind: "daily", id: view.id })}
        @lu-change=${(event: CustomEvent<{ checked: boolean }>) => this._changeDaily(view, { key: "everyDay", value: event.detail.checked })}
      ></aquarium-auto-row>`)}
      ${guard && sentence
        ? html`<aquarium-auto-row
            .icon=${leakState(guard.sensors) === "wet" ? "waterAlert" : "faucet"}
            .label=${sentence.label}
            .value=${sentence.value}
            .switchLabel=${`Close ${guard.valveName} when the aquarium leaks`}
            .checked=${guard.guarded}
            ?alarm=${leakState(guard.sensors) === "wet"}
            @open-details=${() => (this._sheet = { kind: "leak" })}
            @lu-change=${this._guard}
          ></aquarium-auto-row>`
        : nothing}
    </div>`;
  }

  private _renderAlarm(leak: LeakPicture, valve: OutletView | null): TemplateResult | typeof nothing {
    const alarm = leakAlarm(leak);
    if (!alarm) return nothing;
    return html`<aq-notice kind="error" .heading=${alarm.heading} .message=${alarm.message} .actionLabel=${alarm.canClose && valve ? "Close it" : ""} ?busy=${valve?.pending === "off"} @notice-action=${() => valve && void this._switch(valve, false)}></aq-notice>`;
  }

  /** The settings behind a sentence. */
  private _renderSheet(views: readonly OutletView[], leak: LeakPicture | null): TemplateResult {
    const sheet = this._sheet;
    const view = sheet?.kind === "daily" ? views.find((candidate) => candidate.id === sheet.id) : undefined;
    const title = view ? view.name : "Leak protection";
    const flow = this.hass.user?.is_admin === true && this.hass.panels?.flow !== undefined;
    const close = (): void => { this._sheet = null; };
    return html`<aquarium-sheet .open=${sheet !== null && (sheet.kind === "leak" ? leak !== null : view !== undefined)} .label=${title} @closed=${close}>
      <div slot="header"><h2 class="sheet-title">${title}</h2></div>
      ${view?.daily
        ? html`<aquarium-daily-panel .name=${view.name} .on=${view.on} .note=${view.note?.text ?? ""} .used=${usedText(view.daily, clockText(this.hass))} .daily=${view.daily} @daily-change=${(event: CustomEvent<DailyChange>) => this._changeDaily(view, event.detail)}></aquarium-daily-panel>`
        : sheet?.kind === "leak" && leak
          ? html`<aquarium-leak-panel .sensors=${leak.sensors} .guarded=${leak.guarded} .valveName=${leak.valveName} @guard-change=${this._guard}></aquarium-leak-panel>`
          : nothing}
      ${flow ? html`<a slot="footer" class="flow" href="/flow" @click=${close}>${icon("openInNew")}Edit in Flow</a>` : nothing}
    </aquarium-sheet>`;
  }

  private _renderConfirm(views: readonly OutletView[]): TemplateResult | typeof nothing {
    const on = this._confirm?.on === true;
    const view = views.find((candidate) => candidate.id === this._confirm?.id);
    const cost = view ? (on ? onCost(view.role) : offCost(view.role, view.critical)) : null;
    const open = view !== undefined && cost !== null;
    const name = view?.name ?? "";
    const what = view?.role === "valve" ? `${on ? "open" : "close"} ${inSentence(name)}` : `${on ? "turn on" : "turn off"} ${name}`;
    const title = what.charAt(0).toUpperCase() + what.slice(1);
    const close = (): void => { this._confirm = null; };
    return html`<aquarium-sheet .open=${open} .label=${title} @closed=${close} @opened=${this._onConfirmOpened}>
      <div slot="header"><h2 class="sheet-title">${title}?</h2></div>
      <p class="sheet-cost" data-tone=${cost?.tone ?? "neutral"}>${icon(cost?.tone === "danger" ? "alert" : "info")}<span>${cost?.text ?? ""}</span></p>
      <div slot="footer" class="sheet-foot">
        <aquarium-confirm-action tone=${cost?.tone ?? "neutral"} label=${`Hold to ${what}`} complete-label=${on ? "Opening" : "Turning off"} confirm-label=${on ? "Open now" : "Turn off now"} icon=${on ? "faucet" : "power"} @confirmed=${this._confirmed}></aquarium-confirm-action>
        <aq-pill-button class="sheet-cancel" variant="quiet" label=${on ? "Keep it closed" : "Keep it on"} @lu-press=${close}></aq-pill-button>
      </div>
    </aquarium-sheet>`;
  }

  /** The safe choice gets the focus: leaving a filter running costs nothing. */
  private _onConfirmOpened = (): void => {
    this.renderRoot.querySelector(".sheet-cancel")?.shadowRoot?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };

  render() {
    if (!this._config) return nothing;
    if (!this.hass) return html`<ha-card><div class="frame"><aq-notice heading="Waiting for Home Assistant" message="The card connects as soon as Home Assistant has loaded."></aq-notice></div></ha-card>`;
    const config = this._config;
    const views = this._views();
    const leak = this._leak();
    const valve = this._valveView();
    const tiles = valve ? [...views, valve] : views;
    const program = this._programState();
    const now = Date.now();
    const running = program?.active ? describeRunning(program.startedMs, now) : null;
    const total = totalWatts(views.map((view) => view.watts));
    const empty = !config.temperature && tiles.length === 0 && !leak;

    return html`<ha-card @aquarium-toast=${this._onToast}>
      <div class="frame">
        ${empty
          ? html`<div class="pad"><aq-notice kind="info" heading="Nothing to show yet" message="Choose the thermometer and the outlets in the card editor."></aq-notice></div>`
          : html`<div class="layout">
              ${config.temperature ? html`<div class="water-wrap">${this._renderWater()}</div>` : nothing}
              <div class="body">
                ${leak ? this._renderAlarm(leak, valve) : nothing}
                <header class="head">
                  <h2 class="title">${config.name || "Aquarium equipment"}</h2>
                  ${program?.active || total !== null
                    ? html`<div class="chips">
                        ${program?.active ? html`<aq-chip icon="playlistPlay" label=${program.active}></aq-chip>` : nothing}
                        ${running ? html`<aq-chip icon="calendarClock" label=${running}></aq-chip>` : nothing}
                        ${total !== null ? html`<aq-chip icon="flash" label=${`Drawing ${formatWatts(total)}`}></aq-chip>` : nothing}
                      </div>`
                    : nothing}
                </header>
                ${tiles.length > 0 || leak ? html`<div class="grid" role="group" aria-label="Equipment">${tiles.map((view) => this._renderTile(view))}${leak ? this._renderLeakTile(leak) : nothing}</div>` : html`<aq-notice kind="info" heading="No outlets yet" message="Add the switches of your power strip in the card editor."></aq-notice>`}
                ${this._renderAutomatic(views, leak)}
              </div>
            </div>`}
      </div>
      ${this._renderConfirm(tiles)}
      ${this._renderSheet(views, leak)}
      <aq-toast></aq-toast>
    </ha-card>`;
  }

  static styles = [
    TOKENS_CSS,
    CONTROL_CSS,
    css`
      :host { display: block; min-width: 0; }
      ha-card { position: relative; display: block; overflow: hidden; color: var(--lu-ink); font-family: var(--lu-font); }
      .frame { container-type: inline-size; }
      .pad { padding: var(--lu-space-4); }
      .layout { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; }
      .water-wrap { display: flex; flex-direction: column; min-width: 0; }
      .water-wrap aquarium-water-hero { flex: 1 1 auto; }
      .body { display: grid; gap: var(--lu-space-4); min-width: 0; align-content: start; padding: var(--lu-space-4) var(--lu-space-3) var(--lu-space-4); }
      .head { display: grid; gap: var(--lu-space-2); min-width: 0; margin-left: var(--lu-space-2); }
      .title { margin: 0; color: var(--lu-ink); font: 600 var(--lu-type-title)/1.25 var(--lu-font); letter-spacing: -0.01em; overflow-wrap: anywhere; }
      .chips { display: flex; flex-wrap: wrap; gap: var(--lu-space-2); min-width: 0; }
      .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: var(--lu-space-3); min-width: 0; }
      .automatic { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--lu-space-3); min-width: 0; }

      .sheet-title { margin: 0; color: var(--lu-ink); font: 600 var(--lu-type-title)/1.25 var(--lu-font); overflow-wrap: anywhere; }
      .sheet-cost { display: flex; align-items: flex-start; gap: var(--lu-space-3); margin: var(--lu-space-2) 0 var(--lu-space-4); color: var(--lu-ink); font: 400 var(--lu-type-body)/1.5 var(--lu-font); }
      .sheet-cost .icon { flex: none; margin-top: 2px; font-size: 22px; color: var(--lu-ink-2); }
      .sheet-cost[data-tone="danger"] .icon { color: var(--lu-danger); }
      .sheet-foot { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--lu-space-2); }
      .sheet-foot aquarium-confirm-action { flex: 1 1 240px; min-width: 0; }
      .flow { display: inline-flex; align-items: center; gap: var(--lu-space-2); min-height: var(--lu-target); color: var(--lu-ink-2); font: 500 var(--lu-type-label)/1.3 var(--lu-font); text-decoration: none; }
      .flow .icon { font-size: 18px; }
      .flow:hover, .flow:focus-visible { color: var(--lu-ink); }

      @container (min-width: 440px) { .body { padding: var(--lu-space-5) var(--lu-space-4) var(--lu-space-4); } .head { margin-left: 0; } }
      @container (min-width: 720px) {
        .layout { grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); align-items: stretch; }
        .body { padding: var(--lu-space-5); }
      }
    `,
  ];
}

customElements.define("aquarium-equipment-card", AquariumEquipmentCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "aquarium-equipment-card",
  name: "Aquarium equipment",
  description: "Water temperature, the filter, heater, CO2, UV and light outlets, and the leak sensors of an aquarium.",
  preview: true,
});

declare global {
  interface HTMLElementTagNameMap {
    "aquarium-equipment-card": AquariumEquipmentCard;
  }
}
