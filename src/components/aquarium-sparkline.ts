import { LitElement, css, html, nothing, svg, type PropertyValues } from "lit";
import { sparkline, type Band, type HistoryPoint, type Sparkline } from "../lib/equipment.ts";
import { TOKENS_CSS } from "../styles/tokens.ts";

const PAD = 5;

/** A minimal history line: no axes, the comfortable band as a faint stripe behind it and a dot on
 * the latest reading. It is a picture of the shape of the last day; the numbers are said in words
 * by whoever places it (`label` is its text alternative). It fills the box it is given: the drawing
 * is laid over the host, so it never decides the host's size itself. */
export class AquariumSparkline extends LitElement {
  static properties = {
    points: { attribute: false },
    start: { type: Number },
    end: { type: Number },
    band: { attribute: false },
    label: { type: String },
    _width: { state: true },
    _height: { state: true },
  };

  declare points: readonly HistoryPoint[];
  declare start: number;
  declare end: number;
  declare band: Band | null;
  declare label: string;
  declare _width: number;
  declare _height: number;

  private _line: Sparkline | null = null;
  private _resize: ResizeObserver | undefined;

  constructor() {
    super();
    this.points = [];
    this.start = 0;
    this.end = 0;
    this.band = null;
    this.label = "";
    this._width = 0;
    this._height = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this._resize = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      this._width = Math.round(box?.width ?? 0);
      this._height = Math.round(box?.height ?? 0);
    });
    this._resize.observe(this);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this._resize?.disconnect();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (this._width === 0) {
      const box = this.getBoundingClientRect();
      this._width = Math.round(box.width);
      this._height = Math.round(box.height);
    }
    if (changed.has("points") || changed.has("start") || changed.has("end") || changed.has("band") || changed.has("_width") || changed.has("_height")) {
      this._line = this._width > 0 && this._height > 0 ? sparkline(this.points, this.start, this.end, { width: this._width, height: this._height, pad: PAD }, this.band) : null;
    }
  }

  render() {
    const line = this._line;
    const width = this._width;
    const height = this._height;
    if (!line) return nothing;
    return html`<svg width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} role="img" aria-label=${this.label}>
      ${line.band ? svg`<rect class="band" x="0" y=${line.band.top} width=${width} height=${Math.max(0, line.band.bottom - line.band.top)} rx="4"></rect>` : nothing}
      <path class="line" d=${line.path}></path>
      ${line.last ? svg`<circle class="dot" cx=${line.last.x} cy=${line.last.y} r="4"></circle>` : nothing}
    </svg>`;
  }

  static styles = [
    TOKENS_CSS,
    css`
      :host { position: relative; display: block; min-width: 0; min-height: 64px; }
      svg { position: absolute; inset: 0; display: block; overflow: visible; }
      .band { fill: color-mix(in srgb, var(--lu-positive) 16%, transparent); }
      .line { fill: none; stroke: var(--lu-ink); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
      .dot { fill: var(--lu-ink); stroke: var(--lu-card); stroke-width: 2; }
      @media (forced-colors: active) { svg { forced-color-adjust: none; } .line { stroke: CanvasText; } .dot { fill: CanvasText; } }
    `,
  ];
}

customElements.define("aquarium-sparkline", AquariumSparkline);

declare global {
  interface HTMLElementTagNameMap {
    "aquarium-sparkline": AquariumSparkline;
  }
}
