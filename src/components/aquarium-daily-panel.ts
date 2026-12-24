import { LitElement, css, html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import type { DailyHours } from "../lib/daily-hours.ts";
import { formatTime, parseTime } from "../lib/points.ts";
import { CONTROL_CSS, TOKENS_CSS } from "../styles/tokens.ts";
import type { FieldChangeDetail } from "./aquarium-stepper-field.ts";
import "./aq-switch.ts";
import "./aquarium-stepper-field.ts";

/** One change on the page; the card sends it to Home Assistant. */
export type DailyChange = { key: "on"; value: boolean } | { key: "everyDay"; value: boolean } | { key: "start"; value: number } | { key: "hours"; value: number };

/** The settings of an outlet that gets a fixed number of hours a day: on or off now, whether it
 * starts by itself, when, and for how long. It shows what it is given and reports every change as
 * `daily-change`; nothing is kept here. The start time is the platform's own time field, so a phone
 * shows its own wheel and the hours read as the person's phone writes them. */
export class AquariumDailyPanel extends LitElement {
  static properties = {
    name: { type: String },
    on: { type: Boolean },
    note: { type: String },
    used: { type: String },
    daily: { attribute: false },
  };

  declare name: string;
  declare on: boolean;
  /** Until when it is on, or when it comes on next. */
  declare note: string;
  /** How much of its hours is used. */
  declare used: string;
  declare daily: DailyHours | null;

  constructor() {
    super();
    this.name = "";
    this.on = false;
    this.note = "";
    this.used = "";
    this.daily = null;
  }

  private _emit(detail: DailyChange): void {
    this.dispatchEvent(new CustomEvent<DailyChange>("daily-change", { detail, bubbles: true, composed: true }));
  }

  private _onTime = (event: Event): void => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement)) return;
    const minutes = parseTime(field.value);
    if (minutes === null) field.value = formatTime(this.daily?.start ?? 0);
    else if (minutes !== this.daily?.start) this._emit({ key: "start", value: minutes });
  };

  render() {
    const daily = this.daily;
    if (!daily) return nothing;
    return html`<div class="panel">
      <aq-switch label=${`${this.name} now`} hint=${this.note} .checked=${this.on} @lu-change=${(event: CustomEvent<{ checked: boolean }>) => this._emit({ key: "on", value: event.detail.checked })}></aq-switch>
      ${daily.everyDay === null
        ? nothing
        : html`<aq-switch label="Every day" hint="Goes on by itself" .checked=${daily.everyDay} @lu-change=${(event: CustomEvent<{ checked: boolean }>) => this._emit({ key: "everyDay", value: event.detail.checked })}></aq-switch>`}
      <label class="time">
        <span class="label">Goes on at</span>
        <input type="time" required .value=${live(formatTime(daily.start))} @change=${this._onTime} />
      </label>
      <aquarium-stepper-field label="Stays on for" kind="number" unit="h" .value=${daily.hours} .min=${daily.min} .max=${daily.max} @field-change=${(event: CustomEvent<FieldChangeDetail>) => this._emit({ key: "hours", value: event.detail.value })}></aquarium-stepper-field>
      <p class="quiet">${this.used ? html`${this.used}. ` : nothing}${daily.max} hours is the most it gets.</p>
    </div>`;
  }

  static styles = [
    TOKENS_CSS,
    CONTROL_CSS,
    css`
      :host { display: block; min-width: 0; }
      .panel { display: grid; gap: var(--lu-space-2); min-width: 0; }
      .time { display: grid; grid-template-columns: minmax(72px, 112px) minmax(0, 1fr); align-items: center; column-gap: var(--lu-space-2); }
      .label { color: var(--lu-ink); font: 500 var(--lu-type-label)/1.25 var(--lu-font); }
      input { -webkit-appearance: none; appearance: none; display: block; width: 100%; min-width: 0; height: var(--lu-target); margin: 0; padding: 0 var(--lu-space-4); border: 1px solid var(--lu-edge-raised); border-radius: var(--lu-radius-control); background: var(--lu-well); color: var(--lu-ink); color-scheme: inherit; font: 600 var(--lu-type-body)/calc(var(--lu-target) - 2px) var(--lu-font); font-variant-numeric: tabular-nums; text-align: center; cursor: pointer; }
      input::-webkit-date-and-time-value { text-align: center; }
      input::-webkit-datetime-edit { display: block; padding: 0; }
      input::-webkit-datetime-edit-fields-wrapper { justify-content: center; }
      input:focus-visible { outline: 2px solid transparent; background-image: linear-gradient(var(--lu-focus-wash), var(--lu-focus-wash)); box-shadow: var(--lu-focus-landing); }
      .quiet { margin: var(--lu-space-1) 0 0; color: var(--lu-ink-2); font: 400 var(--lu-type-label)/1.45 var(--lu-font); }
    `,
  ];
}

customElements.define("aquarium-daily-panel", AquariumDailyPanel);

declare global {
  interface HTMLElementTagNameMap {
    "aquarium-daily-panel": AquariumDailyPanel;
  }
}
