import { css, html, nothing, type TemplateResult } from "lit";
import type { TankkeeperApi } from "../api";
import { TkView, shared } from "../base";
import { CAMERA, icon } from "../buttons";
import type { CameraInfo, ClaudeSettings, LightInfo, PhotoCheck } from "../types";

/** Fired with the check Analyse tank now ran, so the Overview shows what it found. */
export const ANALYSED = "tk-analysed";

/** Analyse tank now, in the panel's toolbar beside the cog: a photo check, with its notes on hover or focus. */
export class TkAnalyse extends TkView {
  static override properties = {
    ...TkView.properties,
    camera: { state: true },
    claude: { state: true },
    lights: { state: true },
    narrow: { type: Boolean, reflect: true },
    open: { type: Boolean, reflect: true },
  };

  static override styles = [
    shared,
    css`
      :host {
        position: relative;
        display: flex;
        align-items: center;
      }
      button.analyse {
        position: relative;
        display: flex;
        align-items: center;
        gap: var(--tk-space-2);
        height: 36px;
        padding: 0 14px;
        border-radius: 18px;
        border: 1px solid var(--divider-color);
        background: var(--card-background-color, #fff);
        color: var(--primary-text-color);
        font: var(--tk-type-label);
        cursor: pointer;
      }
      button.analyse[aria-disabled="true"] {
        color: var(--disabled-text-color, #9e9e9e);
        cursor: default;
      }
      button.analyse svg {
        width: 18px;
        height: 18px;
        fill: var(--secondary-text-color);
      }
      button.analyse:focus-visible {
        outline: 2px solid var(--tk-accent);
        outline-offset: 2px;
      }
      .dot {
        position: absolute;
        top: 4px;
        left: 26px;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--tk-watch);
        border: 2px solid var(--card-background-color, #fff);
      }
      .pop {
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        z-index: 3;
        width: min(320px, calc(100vw - 32px));
        display: grid;
        gap: var(--tk-space-2);
        padding: 14px 16px;
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        background: var(--card-background-color, #fff);
        box-shadow: 0 6px 24px rgb(0 0 0 / 12%);
        font: var(--tk-type-meta);
        color: var(--secondary-text-color);
        visibility: hidden;
        opacity: 0;
        transition: opacity 0.15s;
      }
      .pop p {
        margin: 0;
      }
      .pop .error {
        color: var(--tk-act);
      }
      :host(:hover) .pop,
      :host(:focus-within) .pop,
      :host([open]) .pop {
        visibility: visible;
        opacity: 1;
      }
      :host([narrow]) button.analyse {
        padding: 0 10px;
      }
      :host([narrow]) button.analyse .label {
        display: none;
      }
      :host([narrow]) .dot {
        left: 20px;
      }
    `,
  ];

  declare camera: CameraInfo | undefined;
  declare claude: ClaudeSettings | undefined;
  declare lights: LightInfo | undefined;
  /** On a phone only the icon shows. */
  declare narrow: boolean;
  /** Whether the notes show without hover or focus: after a tap on a blocked button, or a failed check. */
  declare open: boolean;

  constructor() {
    super();
    this.camera = undefined;
    this.claude = undefined;
    this.lights = undefined;
    this.narrow = false;
    this.open = false;
    this.addEventListener("mouseleave", () => {
      this.close();
    });
    this.addEventListener("focusout", () => {
      this.close();
    });
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.close();
    });
  }

  /** Counts each time the pointer or focus leaves, so a result that lands later does not reopen the notes. */
  private left = 0;

  private close(): void {
    this.left += 1;
    this.open = false;
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const [camera, claude, lights] = await Promise.all([
      api.call<CameraInfo>("get_camera"),
      api.call<ClaudeSettings>("get_claude"),
      api.call<LightInfo>("get_light", { days: 1 }),
    ]);
    return () => {
      this.camera = camera;
      this.claude = claude;
      this.lights = lights;
    };
  }

  /** Why a check can't run now, or undefined when it can. */
  private blocked(lights: LightInfo): string | undefined {
    if (this.busy) return "A check is running.";
    const dark = lights.lights.length > 0 && lights.lights.every((light) => light.state !== "on");
    return dark ? "Every light is off, so the camera sees nothing." : undefined;
  }

  /**
   * Run a check. A blocked button stays focusable, so a tap on a touch screen loads again,
   * as the lights may have come on, and shows why it is still blocked.
   */
  private async analyse(lights: LightInfo): Promise<void> {
    const left = this.left;
    if (this.blocked(lights) !== undefined) {
      if (!this.busy) await this.reload();
      this.open =
        left === this.left && this.lights !== undefined && this.blocked(this.lights) !== undefined;
      return;
    }
    this.open = false;
    const done = await this.run(async (api) => {
      const check = await api.call<PhotoCheck>("check_now");
      this.dispatchEvent(
        new CustomEvent<PhotoCheck>(ANALYSED, { detail: check, bubbles: true, composed: true }),
      );
    });
    this.open = !done && left === this.left;
  }

  override render(): TemplateResult | typeof nothing {
    const { camera, claude, lights } = this;
    if (camera?.camera == null || claude === undefined || lights === undefined) return nothing;
    const blocked = this.blocked(lights);
    const notes = [
      ...(this.error ? [html`<p class="error">${this.error}</p>`] : []),
      ...(blocked === undefined ? [] : [html`<p class="reason">${blocked}</p>`]),
      ...(claude.ai_task === null
        ? [
            html`<p class="no-ai-task">
              No AI task entity is set, so a check takes a photo but Claude does not look at it.
            </p>`,
          ]
        : []),
    ];
    return html`<button
        class="analyse"
        type="button"
        aria-label="Analyse tank now"
        aria-describedby=${notes.length === 0 ? nothing : "notes"}
        aria-disabled=${blocked === undefined ? "false" : "true"}
        @click=${() => void this.analyse(lights)}
      >
        ${icon(CAMERA)}<span class="label">Analyse now</span>
        ${notes.length === 0 ? nothing : html`<span class="dot"></span>`}
      </button>
      ${notes.length === 0 ? nothing : html`<div class="pop" id="notes" role="tooltip">${notes}</div>`}`;
  }
}

customElements.define("tk-analyse", TkAnalyse);
