import { html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import { TkView, shared } from "../base";
import { DELETE, PENCIL, PLUS, iconButton } from "../buttons";
import "../tk-history";
import type { Field, Values } from "../types";

interface Item {
  id: string;
  removed?: string | null;
  [key: string]: unknown;
}

/** How a kind of record is edited in the panel. */
interface Edit {
  idArg: string;
  add: string;
  update: string;
  remove: string;
  fields: Field[];
}

/** A kind of record, added, edited and removed here. */
interface Kind {
  title: string;
  /** One record, in words. */
  noun: string;
  edit: Edit;
  collection: string;
  list: string;
  key: string;
  label: (item: Item) => string;
  lines: (item: Item) => string[];
}

function str(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const KINDS: Record<string, Kind> = {
  notes: {
    title: "Notes",
    noun: "note",
    collection: "notes",
    list: "list_notes",
    key: "notes",
    edit: {
      idArg: "note_id",
      add: "add_note",
      update: "update_note",
      remove: "remove_note",
      fields: [
        { name: "kind", label: "Kind", type: "select", options: ["question", "assumption"] },
        { name: "topic", label: "Topic", type: "text" },
        { name: "text", label: "Text", type: "textarea" },
        { name: "how_to_resolve", label: "How to resolve", type: "textarea" },
      ],
    },
    label: (item) => `${str(item.kind)}: ${str(item.topic)}`,
    lines: (item) => [str(item.text), str(item.how_to_resolve)],
  },
};

/** Notes: list, add, edit and remove them, with each record's history and undo. */
export class TkRecords extends TkView {
  static override properties = {
    ...TkView.properties,
    kind: { attribute: false },
    items: { state: true },
  };

  static override styles = shared;

  declare kind: string;
  declare items: Item[];

  constructor() {
    super();
    this.kind = "";
    this.items = [];
  }

  private get config(): Kind {
    const config = KINDS[this.kind];
    if (config === undefined) throw new Error(`No records called ${this.kind}`);
    return config;
  }

  protected override reloadOn(): string[] {
    return ["api", "kind"];
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const config = this.config;
    const items = (await api.call<Record<string, Item[]>>(config.list))[config.key] ?? [];
    return () => {
      this.items = items;
    };
  }

  private async save(edit: Edit, tool: string, values: Values, id?: string): Promise<boolean> {
    if (Object.keys(values).length === 0) return false;
    const args = id === undefined ? values : { [edit.idArg]: id, ...values };
    return this.run((api) => api.call(tool, args));
  }

  private async removeRecord(edit: Edit, id: string): Promise<void> {
    await this.run((api) => api.call(edit.remove, { [edit.idArg]: id }));
  }

  private actions(config: Kind, item: Item): TemplateResult {
    const edit = config.edit;
    const removed = typeof item.removed === "string";
    return html`<div class="actions">
      ${removed ? html`<span class="muted">Removed ${item.removed}</span>` : nothing}
      ${iconButton({
        icon: PENCIL,
        label: "Edit",
        className: "edit",
        disabled: this.busy,
        onClick: () => {
          this.openDialog(`edit:${item.id}`);
        },
      })}
      ${this.historyButton(config.collection, item.id)}
      ${
        removed
          ? nothing
          : iconButton({
              icon: DELETE,
              label: "Remove",
              className: "remove",
              disabled: this.busy,
              onClick: () => void this.removeRecord(edit, item.id),
            })
      }
    </div>`;
  }

  private item(config: Kind, item: Item): TemplateResult {
    const edit = config.edit;
    return html`<li data-id=${item.id}>
      <div class="row">
        <strong class="grow">${config.label(item)}</strong>
        ${this.actions(config, item)}
      </div>
      ${config
        .lines(item)
        .filter((line) => line !== "")
        .map((line) => html`<div class="muted pre">${line}</div>`)}
      ${this.historyPanel(config.collection, item.id)}
      ${this.formDialog({
        key: `edit:${item.id}`,
        className: "edit",
        heading: `Edit the ${config.noun}`,
        fields: edit.fields,
        values: item,
        save: (values) => this.save(edit, edit.update, values, item.id),
      })}
    </li>`;
  }

  private addButton(config: Kind): TemplateResult {
    return iconButton({
      icon: PLUS,
      label: `Add a ${config.noun}`,
      className: "add",
      disabled: this.busy,
      onClick: () => {
        this.openDialog("add");
      },
    });
  }

  private addDialog(config: Kind): TemplateResult | typeof nothing {
    const edit = config.edit;
    return this.formDialog({
      key: "add",
      className: "add",
      heading: `Add a ${config.noun}`,
      fields: edit.fields,
      submitLabel: "Add",
      submitIcon: PLUS,
      save: (values) => this.save(edit, edit.add, values),
    });
  }

  override render(): TemplateResult {
    const config = this.config;
    return html`
      <section>
        <div class="head">
          <h2 class="grow">${config.title}</h2>
          ${this.addButton(config)}
        </div>
        ${this.renderError()}
        <ul>
          ${repeat(
            this.items,
            (item) => item.id,
            (item) => this.item(config, item),
          )}
        </ul>
        ${this.addDialog(config)}
      </section>
    `;
  }
}

customElements.define("tk-records", TkRecords);
