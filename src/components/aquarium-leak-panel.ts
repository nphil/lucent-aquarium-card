import { LitElement, css, html, nothing } from "lit";
import { batteryTone } from "../lib/equipment.ts";
import { icon } from "../lib/icons.ts";
import type { LeakSensor } from "../lib/leak.ts";
import { CONTROL_CSS, TOKENS_CSS } from "../styles/tokens.ts";
import "./aq-switch.ts";

const STATE_TEXT = { wet: "Wet", dry: "Dry", silent: "No answer" } as const;
const STATE_TONE = { wet: "danger", dry: "positive", silent: "warning" } as const;

/** The leak sensors one by one, with their batteries, and the switch of the automation that closes
 * the valve. It shows what it is given and reports `guard-change` with `{checked}`. */
export class AquariumLeakPanel extends LitElement {
  static properties = {
    sensors: { attribute: false },
    guarded: { attribute: false },
    valveName: { type: String, attribute: "valve-name" },
  };

  declare sensors: readonly LeakSensor[];
  /** The automation is on; null when there is none. */
  declare guarded: boolean | null;
  /** As it reads inside a sentence ("the spigot"). */
  declare valveName: string;

  constructor() {
    super();
    this.sensors = [];
    this.guarded = null;
    this.valveName = "the valve";
  }

  private _onSwitch = (event: CustomEvent<{ checked: boolean }>): void => {
    event.stopPropagation();
    this.dispatchEvent(new CustomEvent("guard-change", { detail: event.detail, bubbles: true, composed: true }));
  };

  render() {
    return html`<div class="panel">
      <ul>
        ${this.sensors.map((sensor) => {
          const low = sensor.battery !== null && batteryTone(sensor.battery) !== "neutral";
          return html`<li>
            <span class="glyph" data-tone=${STATE_TONE[sensor.state]}>${icon(sensor.state === "dry" ? "waterCheck" : "waterAlert")}</span>
            <span class="copy">
              <span class="name">${sensor.name}</span>
              ${sensor.battery === null ? nothing : html`<span class="battery" data-low=${low ? "true" : "false"}>Battery ${sensor.battery}%${low ? ", replace it soon" : ""}</span>`}
            </span>
            <span class="state" data-tone=${STATE_TONE[sensor.state]}><i class="dot"></i>${STATE_TEXT[sensor.state]}</span>
          </li>`;
        })}
      </ul>
      ${this.guarded === null
        ? nothing
        : html`<aq-switch label=${`Close ${this.valveName} when one gets wet`} hint="Alerts the phones too, and keeps it closed until it is dry" .checked=${this.guarded} @lu-change=${this._onSwitch}></aq-switch>`}
    </div>`;
  }

  static styles = [
    TOKENS_CSS,
    CONTROL_CSS,
    css`
      :host { display: block; min-width: 0; }
      .panel { display: grid; gap: var(--lu-space-3); min-width: 0; }
      ul { display: grid; margin: 0; padding: 0; list-style: none; }
      li { display: flex; align-items: center; gap: var(--lu-space-3); min-height: 56px; padding: var(--lu-space-2) 0; border-bottom: 1px solid var(--lu-edge); }
      .glyph { display: grid; flex: none; color: var(--lu-ink-2); font-size: 24px; }
      .glyph[data-tone="danger"] { color: var(--lu-danger); }
      .glyph[data-tone="warning"] { color: var(--lu-warning); }
      .copy { display: grid; flex: 1 1 auto; gap: 2px; min-width: 0; }
      .name { font: 600 var(--lu-type-body)/1.3 var(--lu-font); overflow-wrap: anywhere; }
      .battery { color: var(--lu-ink-2); font: 400 var(--lu-type-caption)/1.35 var(--lu-font); }
      .battery[data-low="true"] { color: var(--lu-warning); }
      .state { display: inline-flex; flex: none; align-items: center; gap: 6px; font: 500 var(--lu-type-label)/1.3 var(--lu-font); }
      .dot { width: 8px; height: 8px; border-radius: 50%; background-color: var(--lu-positive); }
      .state[data-tone="danger"] .dot { background-color: var(--lu-danger); }
      .state[data-tone="warning"] .dot { background-color: var(--lu-warning); }
    `,
  ];
}

customElements.define("aquarium-leak-panel", AquariumLeakPanel);

declare global {
  interface HTMLElementTagNameMap {
    "aquarium-leak-panel": AquariumLeakPanel;
  }
}
