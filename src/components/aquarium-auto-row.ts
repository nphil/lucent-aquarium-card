import { LitElement, css, html, nothing } from "lit";
import { icon, type IconName } from "../lib/icons.ts";
import { CONTROL_CSS, TOKENS_CSS } from "../styles/tokens.ts";
import "./aq-switch.ts";

/** Something Home Assistant does by itself, as one sentence with a switch: "UV lamp every day: 9:00 AM
 * to 5:00 PM". The words are one button that opens the settings (`open-details`); the switch is its
 * own target and never opens them (`lu-change` with `{checked}`). It changes nothing itself. */
export class AquariumAutoRow extends LitElement {
  static properties = {
    icon: { type: String },
    label: { type: String },
    value: { type: String },
    switchLabel: { type: String, attribute: "switch-label" },
    checked: { attribute: false },
    alarm: { type: Boolean, reflect: true },
  };

  declare icon: IconName;
  /** First half of the sentence, quiet. */
  declare label: string;
  /** Second half: what happens. */
  declare value: string;
  declare switchLabel: string;
  /** The switch, or null without one. */
  declare checked: boolean | null;
  declare alarm: boolean;

  constructor() {
    super();
    this.icon = "calendarSync";
    this.label = "";
    this.value = "";
    this.switchLabel = "";
    this.checked = null;
    this.alarm = false;
  }

  private _open(): void {
    this.dispatchEvent(new CustomEvent("open-details", { bubbles: true, composed: true }));
  }

  render() {
    return html`<div class="row">
      <button type="button" class="words" aria-haspopup="dialog" @click=${this._open}>
        <span class="glyph">${icon(this.icon)}</span>
        <span class="copy"><span class="label">${this.label}</span><span class="value">${this.value}</span></span>
      </button>
      ${this.checked === null ? nothing : html`<aq-switch bare label=${this.switchLabel} .checked=${this.checked}></aq-switch>`}
    </div>`;
  }

  static styles = [
    TOKENS_CSS,
    CONTROL_CSS,
    css`
      :host { display: block; min-width: 0; }
      .row { display: flex; align-items: center; height: 100%; min-height: 64px; padding-right: var(--lu-space-1); border: 1px solid var(--lu-edge); border-radius: var(--lu-radius-tile); background-color: var(--lu-tile); overflow: hidden; }
      :host([alarm]) .row { background-color: color-mix(in srgb, var(--lu-danger) 14%, transparent); border-color: color-mix(in srgb, var(--lu-danger) 45%, var(--lu-edge)); }
      .words { display: flex; flex: 1 1 auto; align-items: center; align-self: stretch; gap: var(--lu-space-3); min-width: 0; padding: var(--lu-space-2) var(--lu-space-2) var(--lu-space-2) var(--lu-space-3); border: 0; background-color: transparent; color: var(--lu-ink); text-align: left; cursor: pointer; transition: background-color var(--lu-motion-focus) var(--lu-ease); }
      .words:hover { background-color: var(--lu-hover-wash); }
      .glyph { display: grid; flex: none; place-items: center; width: 36px; color: var(--lu-ink-2); font-size: 24px; }
      :host([alarm]) .glyph { color: var(--lu-danger); }
      .copy { display: grid; gap: 2px; min-width: 0; }
      .label { color: var(--lu-ink-2); font: 500 var(--lu-type-caption)/1.35 var(--lu-font); overflow-wrap: anywhere; }
      .value { font: 600 var(--lu-type-body)/1.3 var(--lu-font); overflow-wrap: anywhere; }
      @media (prefers-reduced-motion: reduce) { .words { transition: none; } }
    `,
  ];
}

customElements.define("aquarium-auto-row", AquariumAutoRow);

declare global {
  interface HTMLElementTagNameMap {
    "aquarium-auto-row": AquariumAutoRow;
  }
}
