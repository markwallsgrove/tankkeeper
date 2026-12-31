import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { errorMessage, type TankkeeperApi } from "./api";
import { ALERT, HISTORY, SAVE, buttonStyles, icon, iconButton } from "./buttons";
import "./tk-dialog";
import "./tk-filter-care";
import "./tk-form";
import type { Field, RecordRequest, TankFilter, Values } from "./types";

/** Fired when a record changed, so the views that show it load again. */
export const CHANGED = "tk-changed";

export const shared = css`
  ${buttonStyles}
  :host {
    display: block;
    color: var(--primary-text-color);
  }
  section,
  .card {
    background: var(--ha-card-background, var(--card-background-color, #fff));
    border-radius: var(--tk-radius-card, 12px);
    border: 1px solid var(--divider-color);
    padding: var(--tk-space-4, 16px) var(--tk-space-5, 24px);
    margin-bottom: var(--tk-space-4, 16px);
  }
  @media (max-width: 600px) {
    section,
    .card {
      padding: var(--tk-space-4, 16px);
    }
  }
  h2 {
    font: var(--tk-type-section, 600 20px / 1.3 sans-serif);
    margin: 0 0 var(--tk-space-3, 12px);
  }
  h3 {
    font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
    margin: var(--tk-space-3, 12px) 0 var(--tk-space-1, 4px);
  }
  .pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  select,
  input {
    font: inherit;
    max-width: 100%;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    padding: var(--tk-space-3, 12px) 0;
    border-bottom: 1px solid var(--divider-color);
    overflow-wrap: anywhere;
  }
  li:last-child {
    border-bottom: none;
  }
  section,
  tk-camera {
    scroll-margin-top: calc(var(--header-height, 56px) + 8px);
  }
  button {
    font: var(--tk-type-label, inherit);
    min-height: 36px;
    padding: 0 var(--tk-space-4, 16px);
    border: 1px solid var(--divider-color);
    border-radius: var(--tk-radius-control, 8px);
    color: var(--primary-text-color);
    background: var(--card-background-color, #fff);
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--tk-accent, var(--primary-color));
    outline-offset: 2px;
  }
  button.primary {
    color: var(--tk-on-accent, #fff);
    background: var(--tk-accent-text, var(--primary-color));
    border-color: var(--tk-accent-text, var(--primary-color));
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .muted {
    color: var(--secondary-text-color);
    font: var(--tk-type-meta, inherit);
  }
  .error {
    color: var(--error-color);
  }
  .action-error {
    display: flex;
    gap: var(--tk-space-3, 12px);
    align-items: flex-start;
    margin-top: var(--tk-space-2, 8px);
    padding: var(--tk-space-3, 12px) var(--tk-space-4, 16px);
    border-radius: var(--tk-radius-control, 8px);
    background: var(--tk-act-tint, #fdecea);
  }
  .action-error .icon {
    flex: none;
    width: 20px;
    height: 20px;
    fill: var(--tk-act, var(--error-color));
  }
  .action-error strong {
    display: block;
    font: var(--tk-type-label, inherit);
    color: var(--tk-act, var(--error-color));
  }
  .level.ok {
    color: var(--tk-ok, var(--success-color));
  }
  .level.watch {
    color: var(--tk-watch, var(--warning-color));
  }
  .level.act {
    color: var(--tk-act, var(--error-color));
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--tk-space-2, 8px);
    margin-bottom: var(--tk-space-3, 12px);
  }
  .head h2 {
    margin: 0;
  }
  .actions.record {
    gap: 8px;
    margin-bottom: 8px;
  }
  li .detail {
    margin-top: 6px;
  }
  .grow {
    flex: 1 1 200px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  details {
    margin-top: 6px;
  }
  summary {
    cursor: pointer;
    color: var(--tk-accent-text, var(--primary-color));
  }
  .chart {
    width: 100%;
    height: auto;
    max-height: 220px;
  }
  .chart .axis {
    stroke: var(--divider-color);
  }
  .chart .tick {
    font-size: 9px;
    fill: var(--secondary-text-color);
  }
  .chart .target {
    stroke-dasharray: 4 3;
  }
  .chart .line-label {
    font-size: 8px;
  }
  .chart .off {
    fill: var(--divider-color);
  }
  .chart .on {
    fill: var(--warning-color, #f4b400);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 0.85em;
  }
  .legend li {
    border: none;
    padding: 0;
  }
  .swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    margin-right: 4px;
  }
  .swatch.hollow {
    box-sizing: border-box;
    border: 2px solid;
    background: none;
  }
  .charts {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 12px;
  }
  .charts h3 {
    margin-top: 0;
  }
  dl.facts {
    display: grid;
    grid-template-columns: minmax(120px, max-content) 1fr;
    gap: 4px 12px;
    margin: 0 0 8px;
  }
  dl.facts dt {
    color: var(--secondary-text-color);
  }
  dl.facts dd {
    margin: 0;
    min-width: 0;
  }
  dl.facts .wide {
    grid-column: 1 / -1;
  }
  dl.facts dt.wide {
    margin-top: 4px;
  }
  .snippet {
    display: block;
    font-size: 0.9em;
  }
  mark {
    background: var(--warning-color, #f4b400);
    color: inherit;
  }
  .dash {
    display: inline-block;
    width: 14px;
    border-top: 2px dashed;
    margin-right: 4px;
    vertical-align: middle;
  }
`;

/** Fired to open the panel's chat, about one item or to go on with a saved conversation. */
export const CHAT = "tk-chat";

/** What the chat starts with: an item to discuss, named only by its id, or a saved conversation to go on with. */
export interface ChatStart {
  /** An ask carries the owner's words as its id, and the chat sends them. */
  kind: "proposal" | "photo" | "review" | "status" | "note" | "ask" | "resume";
  id: string;
}

/** Ask the panel to open its chat, from an element inside it. */
export function openChat(from: HTMLElement, start: ChatStart): void {
  from.dispatchEvent(
    new CustomEvent<ChatStart>(CHAT, { detail: start, bubbles: true, composed: true }),
  );
}

export const PAGE = "tk-page";

/** Ask the panel to open one of its pages, from an element inside it. */
export function openPage(from: HTMLElement, page: string): void {
  from.dispatchEvent(
    new CustomEvent<string>(PAGE, { detail: page, bubbles: true, composed: true }),
  );
}

export const RECORD = "tk-record";

/** Ask the panel to open the form that records a task, on the page that has it, from an element inside it. */
export function openRecord(from: HTMLElement, request: RecordRequest): void {
  from.dispatchEvent(
    new CustomEvent<RecordRequest>(RECORD, { detail: request, bubbles: true, composed: true }),
  );
}

export const RECORD_DONE = "tk-record-done";

/** Tell the panel the form it opened for a task has closed, so it stops asking for it. */
export function recordDone(from: HTMLElement): void {
  from.dispatchEvent(new CustomEvent(RECORD_DONE, { bubbles: true, composed: true }));
}

export const GALLERY = "tk-gallery";

/** Ask the panel to open the photo gallery, or go back from it, from an element inside it. */
export function openGallery(from: HTMLElement, open = true): void {
  from.dispatchEvent(
    new CustomEvent<boolean>(GALLERY, { detail: open, bubbles: true, composed: true }),
  );
}

/** A form in its own dialog: what it is called, the fields and values it starts with, and how it saves. */
export interface FormDialog {
  /** Which dialog this is. One dialog is open at a time. */
  key: string;
  className: string;
  heading: string;
  fields: Field[];
  values?: object;
  submitLabel?: string;
  submitIcon?: string;
  /** Shown above the form, such as a choice that changes its fields. */
  above?: TemplateResult;
  /** Save what the form sent. The dialog closes once this returns true. */
  save: (values: Values) => Promise<boolean>;
}

/** The filter care form in its dialog: which filter, the task saving completes, and how it saves. */
export interface CareDialog {
  key: string;
  filter: TankFilter;
  /** The texts of the tasks that saving completes. */
  tasks: readonly string[];
  /** Save record_filter_check's arguments. The dialog closes once this returns true. */
  save: (args: Values) => Promise<boolean>;
}

/** Where an action's error shows: on the item it acted on, under a heading, not at the top of the view. */
export interface ActionPlace {
  /** The item's id. */
  key: string;
  heading: string;
}

interface ActionError {
  heading: string;
  message: string;
}

/** A view that loads from the API, and loads again when a record it shows changed. */
export abstract class TkView extends LitElement {
  static override properties = {
    api: { attribute: false },
    error: { state: true },
    busy: { state: true },
    version: { state: true },
    dialog: { state: true },
    openHistories: { state: true },
    actionErrors: { state: true },
  };

  declare api: TankkeeperApi | undefined;
  declare error: string;
  declare busy: boolean;
  declare version: number;
  /** The open dialog's key. */
  declare dialog: string | undefined;
  /** The keys of the histories that are open. */
  declare openHistories: ReadonlySet<string>;
  /** The errors of failed actions, by the key of the item each acted on. */
  declare actionErrors: ReadonlyMap<string, ActionError>;
  private loads = 0;

  constructor() {
    super();
    this.api = undefined;
    this.error = "";
    this.busy = false;
    this.version = 0;
    this.dialog = undefined;
    this.openHistories = new Set();
    this.actionErrors = new Map();
    this.addEventListener(CHANGED, (event) => {
      if (event.composedPath()[0] !== this) void this.reload();
    });
  }

  /** The properties that make the view load again. */
  protected reloadOn(): string[] {
    return ["api"];
  }

  /** Fetch what the view shows. The function it returns puts it on screen. */
  protected abstract load(api: TankkeeperApi): Promise<() => void>;

  protected override willUpdate(changed: PropertyValues): void {
    if (this.reloadOn().some((name) => changed.has(name))) void this.reload();
  }

  /** Load again. Only the latest load is shown, so a slow older answer can't replace a newer one. */
  async reload(): Promise<void> {
    const api = this.api;
    if (api === undefined) return;
    this.loads += 1;
    const load = this.loads;
    try {
      const show = await this.load(api);
      if (load !== this.loads) return;
      show();
      this.error = "";
      this.version += 1;
    } catch (error: unknown) {
      if (load === this.loads) this.error = errorMessage(error);
    }
  }

  /** Run an action, then load again. Returns whether it worked. With a place, its error shows there. */
  protected async run(
    action: (api: TankkeeperApi) => Promise<unknown>,
    place?: ActionPlace,
  ): Promise<boolean> {
    const api = this.api;
    if (api === undefined) return false;
    this.busy = true;
    try {
      await action(api);
      this.error = "";
      if (place !== undefined) this.setActionError(place.key, undefined);
      await this.reload();
      return true;
    } catch (error: unknown) {
      const message = errorMessage(error);
      if (place === undefined) this.error = message;
      else this.setActionError(place.key, { heading: place.heading, message });
      return false;
    } finally {
      this.busy = false;
    }
  }

  private setActionError(key: string, error: ActionError | undefined): void {
    const errors = new Map(this.actionErrors);
    if (error === undefined) errors.delete(key);
    else errors.set(key, error);
    this.actionErrors = errors;
  }

  /** The error of the last failed action on an item, to show beside its buttons. */
  protected renderActionError(key: string): TemplateResult | typeof nothing {
    const error = this.actionErrors.get(key);
    if (error === undefined) return nothing;
    return html`<div class="action-error" role="alert">
      ${icon(ALERT)}
      <div><strong>${error.heading}</strong> <span>${error.message}</span></div>
    </div>`;
  }

  /** Tell the views around this one that a record changed. */
  protected changed(): void {
    this.dispatchEvent(new CustomEvent(CHANGED, { bubbles: true, composed: true }));
  }

  /** Open a dialog, without the error of what was done before. */
  protected openDialog(key: string): void {
    this.error = "";
    this.dialog = key;
  }

  /** The view's error. While a dialog is open, the dialog shows it instead. */
  protected renderError(): TemplateResult | typeof nothing {
    return this.dialog === undefined && this.error
      ? html`<p class="error">${this.error}</p>`
      : nothing;
  }

  /** The form in its dialog while that dialog is open. Errors show in it, and it closes after a save. */
  protected formDialog(form: FormDialog): TemplateResult | typeof nothing {
    if (this.dialog !== form.key) return nothing;
    return html`<tk-dialog
      class=${form.className}
      heading=${form.heading}
      @tk-dialog-closed=${() => {
        this.dialog = undefined;
      }}
    >
      ${form.above ?? nothing}
      <tk-form
        class=${form.className}
        .fields=${form.fields}
        .values=${form.values ?? {}}
        .submitLabel=${form.submitLabel ?? "Save"}
        .submitIcon=${form.submitIcon ?? SAVE}
        .busy=${this.busy}
        .error=${this.error}
        @tk-save=${async (event: CustomEvent<Values>) => {
          if (await form.save(event.detail)) this.dialog = undefined;
        }}
      ></tk-form>
    </tk-dialog>`;
  }

  /** The filter care form in its dialog while that dialog is open. */
  protected careDialog(dialog: CareDialog): TemplateResult | typeof nothing {
    if (this.dialog !== dialog.key) return nothing;
    return html`<tk-dialog
      class="care"
      heading="What did you do?"
      @tk-dialog-closed=${() => {
        this.dialog = undefined;
      }}
    >
      <tk-filter-care
        .filter=${dialog.filter}
        .tasks=${dialog.tasks}
        .busy=${this.busy}
        .error=${this.error}
        @tk-save=${async (event: CustomEvent<Values>) => {
          if (await dialog.save(event.detail)) this.dialog = undefined;
        }}
      ></tk-filter-care>
    </tk-dialog>`;
  }

  /** Open a record's history, or close it when it is open. */
  protected toggleHistory(collection: string, recordId: string): void {
    const key = `${collection}/${recordId}`;
    const open = new Set(this.openHistories);
    if (!open.delete(key)) open.add(key);
    this.openHistories = open;
  }

  /** The icon button that opens and closes a record's history. */
  protected historyButton(collection: string, recordId: string): TemplateResult {
    return iconButton({
      icon: HISTORY,
      label: "History",
      className: "history",
      onClick: () => {
        this.toggleHistory(collection, recordId);
      },
    });
  }

  /** A record's history with Undo, while its history button has it open. */
  protected historyPanel(collection: string, recordId: string): TemplateResult | typeof nothing {
    if (!this.openHistories.has(`${collection}/${recordId}`)) return nothing;
    return html`<tk-history
      .api=${this.api}
      .collection=${collection}
      .recordId=${recordId}
      .stamp=${this.version}
    ></tk-history>`;
  }

  /** A record's history button, on its own line, with the history under it while it is open. */
  protected historyDetails(collection: string, recordId: string): TemplateResult {
    return html`<div class="actions">${this.historyButton(collection, recordId)}</div>
      ${this.historyPanel(collection, recordId)}`;
  }
}
