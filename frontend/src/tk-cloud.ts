import { mdiCloudOutline } from "@mdi/js";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { errorMessage, type TankkeeperApi } from "./api";
import { shared } from "./base";
import { SAVE, textButton } from "./buttons";
import type { CloudSettings, CloudTopUp } from "./types";

const ACCOUNT_URL = "https://tank-keeper.com/account";
/** Today's spend, as a share of the limit, that brings up the warning. */
const NEAR_LIMIT = 0.9;

function credits(count: number): string {
  return `${count.toLocaleString("en")} credits`;
}

/**
 * The TankKeeper Cloud card: the credits left, today's spend, the daily credit limit and auto top-up.
 * It reads the settings through the tank's key, and shows nothing while the tank is not linked.
 */
export class TkCloud extends LitElement {
  static override properties = {
    api: { attribute: false },
    settings: { state: true },
    cap: { state: true },
    topUp: { state: true },
    busy: { state: true },
    error: { state: true },
  };

  declare api: TankkeeperApi | undefined;
  declare settings: CloudSettings | undefined;
  declare cap: number;
  declare topUp: CloudTopUp;
  declare busy: boolean;
  declare error: string;

  constructor() {
    super();
    this.api = undefined;
    this.settings = undefined;
    this.cap = 0;
    this.topUp = { on: false, below: 0, pack: 0 };
    this.busy = false;
    this.error = "";
  }

  static override styles = [
    shared,
    css`
      section {
        display: grid;
        gap: var(--tk-space-4, 16px);
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3, 12px);
      }
      h2 {
        flex: 1;
        margin: 0;
      }
      ha-svg-icon {
        --mdc-icon-size: 20px;
        color: var(--secondary-text-color);
      }
      a {
        color: var(--tk-accent-text, var(--primary-color));
      }
      p {
        margin: 0;
      }
      .balance strong {
        display: block;
        font: var(--tk-type-title, 500 18px / 1.3 sans-serif);
      }
      .muted {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
      }
      .notice {
        padding: var(--tk-space-2, 8px) var(--tk-space-3, 12px);
        border-radius: var(--tk-radius-control, 8px);
        color: var(--tk-watch);
        background: var(--tk-watch-tint);
      }
      form {
        display: grid;
        gap: var(--tk-space-3, 12px);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 0.9em;
        color: var(--secondary-text-color);
      }
      label.check {
        display: flex;
        align-items: center;
        gap: var(--tk-space-2, 8px);
        color: var(--primary-text-color);
      }
      select {
        font: inherit;
        padding: 6px;
        color: var(--primary-text-color);
        background: var(--input-fill-color, var(--secondary-background-color));
        border: 1px solid var(--divider-color);
        border-radius: 4px;
        width: 100%;
      }
      .error {
        color: var(--error-color);
      }
    `,
  ];

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("api")) void this.load();
  }

  private async load(): Promise<void> {
    const api = this.api;
    if (api === undefined) return;
    try {
      this.show(await api.cloudSettings());
    } catch (error: unknown) {
      this.settings = undefined;
      const linked = (Object(error) as { code?: unknown }).code !== "not_linked";
      this.error = linked ? errorMessage(error) : "";
    }
  }

  private show(settings: CloudSettings): void {
    this.settings = settings;
    this.cap = settings.daily_cap;
    const { on, below, pack } = settings.top_up;
    this.topUp = { on, below, pack };
    this.error = "";
  }

  private async save(event: Event): Promise<void> {
    event.preventDefault();
    const api = this.api;
    if (api === undefined) return;
    this.busy = true;
    try {
      this.show(await api.setCloudSettings({ daily_cap: this.cap, top_up: this.topUp }));
    } catch (error: unknown) {
      this.error = errorMessage(error);
    } finally {
      this.busy = false;
    }
  }

  private head(): TemplateResult {
    return html`<div class="head">
      <ha-svg-icon .path=${mdiCloudOutline}></ha-svg-icon>
      <h2>TankKeeper Cloud</h2>
      <a class="buy" href=${ACCOUNT_URL} target="_blank" rel="noopener">Buy credits</a>
    </div>`;
  }

  private select(
    name: string,
    value: number,
    choices: [number, string][],
    pick: (value: number) => void,
  ): TemplateResult {
    return html`<select
      name=${name}
      .value=${String(value)}
      ?disabled=${this.busy}
      @change=${(event: Event) => {
        pick(Number((event.target as HTMLSelectElement).value));
      }}
    >
      ${choices.map(
        ([choice, label]) =>
          html`<option value=${String(choice)} ?selected=${choice === value}>${label}</option>`,
      )}
    </select>`;
  }

  private notice(settings: CloudSettings): TemplateResult | typeof nothing {
    if (settings.spent_today < settings.daily_cap * NEAR_LIMIT) return nothing;
    const reached = settings.spent_today >= settings.daily_cap;
    return html`<p class="notice">
      ${reached ? "Today's limit is reached." : "Almost at today's limit."} Claude starts again at
      midnight UTC.
    </p>`;
  }

  private renderTopUp(settings: CloudSettings): TemplateResult {
    const { choices } = settings;
    return html`<label class="check">
        <input
          type="checkbox"
          name="on"
          .checked=${this.topUp.on}
          ?disabled=${this.busy || !settings.has_card}
          @change=${(event: Event) => {
            this.topUp = { ...this.topUp, on: (event.target as HTMLInputElement).checked };
          }}
        />
        Top up when credits run low
      </label>
      ${
        settings.has_card
          ? nothing
          : html`<p class="muted">Save a card at tank-keeper.com/account to turn this on.</p>`
      }
      ${
        this.topUp.on && settings.has_card
          ? html`<label
                >When credits drop below
                ${this.select(
                  "below",
                  this.topUp.below,
                  choices.top_up_below.map((below) => [below, credits(below)]),
                  (below) => {
                    this.topUp = { ...this.topUp, below };
                  },
                )}</label
              >
              <label
                >Buy
                ${this.select(
                  "pack",
                  this.topUp.pack,
                  choices.packs.map((pack) => [
                    pack.dollars,
                    `${credits(pack.credits)} for $${String(pack.dollars)}`,
                  ]),
                  (pack) => {
                    this.topUp = { ...this.topUp, pack };
                  },
                )}</label
              >`
          : nothing
      }`;
  }

  protected override render(): TemplateResult | typeof nothing {
    const settings = this.settings;
    if (settings === undefined) {
      return this.error === ""
        ? nothing
        : html`<section>
            ${this.head()}
            <p class="error">${this.error}</p>
          </section>`;
    }
    return html`<section>
      ${this.head()}
      <p class="balance">
        <strong>${credits(settings.credits)} left</strong>
        <span class="muted"
          >${settings.spent_today.toLocaleString("en")} of ${credits(settings.daily_cap)} spent
          today</span
        >
      </p>
      ${this.notice(settings)}
      <form @submit=${(event: Event) => void this.save(event)}>
        <label
          >Daily credit limit
          ${this.select(
            "daily_cap",
            this.cap,
            settings.choices.daily_cap.map((cap) => [cap, credits(cap)]),
            (cap) => {
              this.cap = cap;
            },
          )}</label
        >
        ${this.renderTopUp(settings)}
        ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
        ${textButton({
          icon: SAVE,
          label: "Save",
          className: "save",
          type: "submit",
          primary: true,
          disabled: this.busy,
        })}
      </form>
    </section>`;
  }
}

customElements.define("tk-cloud", TkCloud);
