import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { MORE, buttonStyles, icon, textButton } from "./buttons";

/** A row's secondary action. One with confirm asks that question before it runs. */
export interface MenuItem {
  icon: string;
  label: string;
  className: string;
  onClick: () => void;
  confirm?: string;
}

/**
 * A row's ⋮ button with its secondary actions in a menu. An item with a confirm question asks it first.
 * Focus moves into the menu when it opens. It closes after an item runs, on Escape, on a click outside it,
 * on the ⋮ button, when it is disabled and when it leaves the page.
 */
export class TkMenu extends LitElement {
  static override properties = {
    items: { attribute: false },
    disabled: { type: Boolean },
    open: { state: true },
    asking: { state: true },
  };

  static override styles = [
    buttonStyles,
    css`
      :host {
        position: relative;
        display: inline-block;
      }
      .menu {
        position: absolute;
        right: 0;
        top: 100%;
        z-index: 2;
        min-width: 200px;
        display: flex;
        flex-direction: column;
        padding: var(--tk-space-1, 4px) 0;
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
        background: var(--ha-card-background, var(--card-background-color, #fff));
        box-shadow: 0 4px 16px rgb(0 0 0 / 16%);
      }
      .menu > button {
        justify-content: flex-start;
        min-height: 44px;
        padding: 0 var(--tk-space-4, 16px);
        border: none;
        border-radius: 0;
        font: var(--tk-type-body, 400 16px / 1.5 sans-serif);
        color: var(--primary-text-color);
        background: none;
        cursor: pointer;
      }
      .menu > button:hover,
      .menu > button:focus-visible {
        background: var(--tk-accent-tint, rgb(0 0 0 / 6%));
      }
      [role="alertdialog"] {
        padding: var(--tk-space-3, 12px) var(--tk-space-4, 16px);
      }
      [role="alertdialog"] p {
        margin: 0 0 var(--tk-space-3, 12px);
      }
      [role="alertdialog"] .actions {
        justify-content: flex-end;
        gap: var(--tk-space-2, 8px);
      }
      [role="alertdialog"] button {
        min-height: 36px;
        padding: 0 var(--tk-space-4, 16px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        color: var(--primary-text-color);
        background: none;
        cursor: pointer;
      }
      [role="alertdialog"] button.confirm {
        color: #fff;
        background: var(--tk-act, var(--error-color));
        border-color: var(--tk-act, var(--error-color));
      }
    `,
  ];

  declare items: MenuItem[];
  declare disabled: boolean;
  declare open: boolean;
  /** The item whose confirm question shows. */
  declare asking: MenuItem | undefined;

  private readonly outside = (event: Event): void => {
    if (!event.composedPath().includes(this)) this.close();
  };

  constructor() {
    super();
    this.items = [];
    this.disabled = false;
    this.open = false;
    this.asking = undefined;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.close();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("disabled") && this.disabled && this.open) this.close();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (this.open && (changed.has("open") || changed.has("asking"))) {
      this.renderRoot.querySelector<HTMLElement>(".menu button")?.focus();
    }
  }

  private toggle(): void {
    if (this.open) {
      this.close();
      return;
    }
    if (this.disabled) return;
    this.open = true;
    document.addEventListener("pointerdown", this.outside);
  }

  private close(): void {
    this.open = false;
    this.asking = undefined;
    document.removeEventListener("pointerdown", this.outside);
  }

  private pick(item: MenuItem): void {
    if (item.confirm !== undefined && this.asking !== item) {
      this.asking = item;
      return;
    }
    this.close();
    item.onClick();
  }

  private renderItems(): TemplateResult {
    const asking = this.asking;
    if (asking !== undefined) {
      return html`<div class="menu" role="alertdialog" aria-labelledby="ask">
        <p id="ask">${asking.confirm}</p>
        <div class="actions">
          <button
            class="cancel"
            type="button"
            @click=${() => {
              this.close();
            }}
          >
            Cancel
          </button>
          ${textButton({
            icon: asking.icon,
            label: asking.label,
            className: "confirm",
            onClick: () => {
              this.pick(asking);
            },
          })}
        </div>
      </div>`;
    }
    return html`<div class="menu" role="menu">
      ${this.items.map(
        (item) =>
          html`<button
            class="${item.className} with-icon"
            type="button"
            role="menuitem"
            @click=${() => {
              this.pick(item);
            }}
          >
            ${icon(item.icon)}<span>${item.label}</span>
          </button>`,
      )}
    </div>`;
  }

  override render(): TemplateResult {
    return html`<ha-icon-button
        class="more"
        .path=${MORE}
        label="More"
        aria-haspopup="menu"
        aria-expanded=${String(this.open)}
        ?disabled=${this.disabled}
        @click=${() => {
          this.toggle();
        }}
      ></ha-icon-button>
      ${
        this.open
          ? html`<div
              @keydown=${(event: KeyboardEvent) => {
                if (event.key === "Escape") this.close();
              }}
            >
              ${this.renderItems()}
            </div>`
          : nothing
      }`;
  }
}

customElements.define("tk-menu", TkMenu);
