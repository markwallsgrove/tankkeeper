import {
  mdiChevronRight,
  mdiFlaskOutline,
  mdiNoteTextOutline,
  mdiSprout,
  mdiWaterOutline,
} from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { TankkeeperApi } from "../api";
import { TkView, openChat, openPage, shared } from "../base";
import { SEND, textButton } from "../buttons";
import { shortTime, sourceText } from "../format";
import type { Conversation, Decision, Note } from "../types";

const CONVERSATIONS = 5;
const CONVERSATIONS_ON_PHONE = 3;
const DECISIONS = 5;

/** Questions to start a chat with, the same for every tank. */
const SUGGESTIONS: [string, string][] = [
  ["How is the tank doing?", mdiWaterOutline],
  ["Is the cycle on track?", mdiFlaskOutline],
  ["How are the plants?", mdiSprout],
];

function count(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}

/** Each topic in the order it is first seen, with how many questions and assumptions it has. */
function topics(notes: Note[]): [string, string][] {
  const found = new Map<string, { question: number; assumption: number }>();
  for (const note of notes) {
    const counts = found.get(note.topic) ?? { question: 0, assumption: 0 };
    counts[note.kind] += 1;
    found.set(note.topic, counts);
  }
  return [...found].map(([topic, counts]) => [
    topic,
    [
      counts.question === 0 ? "" : count(counts.question, "question"),
      counts.assumption === 0 ? "" : count(counts.assumption, "assumption"),
    ]
      .filter((part) => part !== "")
      .join(", "),
  ]);
}

/** Where to start with Claude: ask, answer what is waiting, or go back to a chat, a decision or a note. */
export class TkClaudeHome extends TkView {
  static override properties = {
    ...TkView.properties,
    narrow: { type: Boolean },
    notes: { state: true },
    conversations: { state: true },
    decisions: { state: true },
    words: { state: true },
  };

  static override styles = [
    shared,
    css`
      .hero {
        max-width: 760px;
        margin-inline: auto;
      }
      form.ask {
        display: flex;
        gap: var(--tk-space-2, 8px);
      }
      form.ask input {
        flex: 1;
        min-width: 0;
        min-height: 44px;
        padding: 0 var(--tk-space-3, 12px);
        color: var(--primary-text-color);
        background: var(--secondary-background-color, transparent);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
      }
      .suggestions {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: var(--tk-space-2, 8px);
        margin-top: var(--tk-space-3, 12px);
      }
      .suggestion {
        display: flex;
        align-items: center;
        gap: var(--tk-space-2, 8px);
        min-height: 44px;
        text-align: left;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: 0 var(--tk-space-4, 16px);
        align-items: start;
      }
      h3 {
        display: flex;
        justify-content: space-between;
        margin-top: 0;
      }
      h3 .count {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, inherit);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3, 12px);
        padding: var(--tk-space-2, 8px) 0;
        border-top: 1px solid var(--divider-color);
      }
      li:first-child {
        border-top: 0;
      }
      button.open {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3, 12px);
        width: 100%;
        min-height: 44px;
        padding: 0;
        text-align: left;
        color: var(--primary-text-color);
        background: transparent;
        border: 0;
      }
      .text {
        display: grid;
        flex: 1;
        min-width: 0;
      }
      .sub {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, inherit);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .number {
        color: var(--secondary-text-color);
        font-variant-numeric: tabular-nums;
      }
      .chips {
        display: flex;
        gap: var(--tk-space-2, 8px);
        margin-bottom: var(--tk-space-2, 8px);
      }
      .chip {
        padding: 2px var(--tk-space-2, 8px);
        border-radius: 999px;
        background: var(--tk-accent-soft, var(--secondary-background-color));
        font: var(--tk-type-meta, inherit);
      }
      ha-svg-icon {
        --mdc-icon-size: 20px;
        color: var(--secondary-text-color);
        flex: none;
      }
      li.question {
        display: grid;
        gap: var(--tk-space-2, 8px);
        padding: var(--tk-space-3, 12px) 0;
      }
      .question .foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--tk-space-2, 8px);
      }
      .question .topic {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, inherit);
      }
      .all {
        margin-top: var(--tk-space-2, 8px);
      }
    `,
  ];

  declare narrow: boolean;
  declare notes: Note[];
  declare conversations: Conversation[];
  declare decisions: Decision[];
  declare words: string;

  constructor() {
    super();
    this.narrow = false;
    this.notes = [];
    this.conversations = [];
    this.decisions = [];
    this.words = "";
  }

  protected override reloadOn(): string[] {
    return ["api", "narrow"];
  }

  /** A phone shows no decisions, so it does not load them. */
  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const [notes, conversations, decisions] = await Promise.all([
      api.call<{ notes: Note[] }>("list_notes", {}),
      api.call<{ conversations: Conversation[] }>("list_conversations", { limit: CONVERSATIONS }),
      this.narrow ? { decisions: [] } : api.call<{ decisions: Decision[] }>("list_decisions", {}),
    ]);
    return () => {
      this.notes = notes.notes;
      this.conversations = conversations.conversations;
      this.decisions = decisions.decisions
        .filter((decision) => decision.status !== "replaced")
        .sort((a, b) => b.number - a.number);
    };
  }

  private ask(words: string): void {
    const asked = words.trim();
    if (asked === "") return;
    this.words = "";
    openChat(this, { kind: "ask", id: asked });
  }

  private all(page: string, label: string): TemplateResult {
    return textButton({
      icon: mdiChevronRight,
      label,
      className: "all",
      onClick: () => {
        openPage(this, page);
      },
    });
  }

  private renderHero(): TemplateResult {
    return html`<section class="hero">
      <h2>What would you like to know?</h2>
      <form
        class="ask"
        @submit=${(event: Event) => {
          event.preventDefault();
          this.ask(this.words);
        }}
      >
        <input
          aria-label="Ask about the tank"
          placeholder="Ask about the tank"
          .value=${live(this.words)}
          @input=${(event: Event) => {
            this.words = (event.target as HTMLInputElement).value;
          }}
        />
        ${textButton({ icon: SEND, label: "Send", className: "send", type: "submit", primary: true, onClick: () => undefined })}
      </form>
      <div class="suggestions">
        ${SUGGESTIONS.map(
          ([words, path]) =>
            html`<button
              class="suggestion"
              type="button"
              @click=${() => {
                this.ask(words);
              }}
            >
              <ha-svg-icon .path=${path}></ha-svg-icon>${words}
            </button>`,
        )}
      </div>
    </section>`;
  }

  private renderWaiting(): TemplateResult {
    const questions = this.notes.filter((note) => note.kind === "question");
    return html`<section class="waiting">
      <h3>Waiting for you</h3>
      ${
        questions.length === 0
          ? html`<p class="muted">Nothing is waiting for you.</p>`
          : html`<ul>
              ${questions.map(
                (note) =>
                  html`<li class="question">
                    <span>${note.text}</span>
                    <div class="foot">
                      <span class="topic">${note.topic}</span>
                      ${textButton({
                        icon: mdiChevronRight,
                        label: "Answer",
                        className: "answer",
                        onClick: () => {
                          openChat(this, { kind: "note", id: note.id });
                        },
                      })}
                    </div>
                  </li>`,
              )}
            </ul>`
      }
    </section>`;
  }

  private renderConversations(): TemplateResult {
    const shown = this.conversations.slice(0, this.narrow ? CONVERSATIONS_ON_PHONE : CONVERSATIONS);
    return html`<section class="conversations">
      <h3>${this.narrow ? "Recent" : "Conversations"}</h3>
      ${
        shown.length === 0
          ? html`<p class="muted">No conversations yet.</p>`
          : html`<ul>
              ${shown.map(
                (conversation) =>
                  html`<li data-id=${conversation.id}>
                    <button
                      class="open"
                      @click=${() => {
                        openChat(this, { kind: "resume", id: conversation.id });
                      }}
                    >
                      <span class="text"
                        ><span>${conversation.name}</span>
                        <span class="sub"
                          >${shortTime(conversation.updated)}${
                            conversation.source === "panel"
                              ? nothing
                              : `, via ${sourceText(conversation.source)}`
                          }</span
                        ></span
                      >
                      <ha-svg-icon .path=${mdiChevronRight}></ha-svg-icon>
                    </button>
                  </li>`,
              )}
            </ul>`
      }
      ${this.all("conversations", "All conversations")}
    </section>`;
  }

  private renderDecisions(): TemplateResult {
    return html`<section class="decisions">
      <h3>Decisions <span class="count">${this.decisions.length}</span></h3>
      <ul>
        ${this.decisions.slice(0, DECISIONS).map(
          (decision) =>
            html`<li>
              <span class="number">${String(decision.number).padStart(4, "0")}</span>
              <span class="text">${decision.title}</span>
            </li>`,
        )}
      </ul>
      ${this.all("decisions", `All ${count(this.decisions.length, "decision")}`)}
    </section>`;
  }

  private renderNotes(): TemplateResult {
    const questions = this.notes.filter((note) => note.kind === "question").length;
    const assumptions = this.notes.length - questions;
    return html`<section class="notes">
      <h3>Notes <span class="count">${this.notes.length}</span></h3>
      <div class="chips">
        <span class="chip">${count(questions, "question")}</span>
        <span class="chip">${count(assumptions, "assumption")}</span>
      </div>
      <ul>
        ${topics(this.notes).map(
          ([topic, summary]) =>
            html`<li>
              <ha-svg-icon .path=${mdiNoteTextOutline}></ha-svg-icon>
              <span class="text"><span>${topic}</span> <span class="sub">${summary}</span></span>
            </li>`,
        )}
      </ul>
      ${this.all("notes", "All notes")}
    </section>`;
  }

  override render(): TemplateResult {
    return html`${this.error ? html`<p class="error">${this.error}</p>` : nothing}
    ${this.renderHero()}
    ${
      this.narrow
        ? html`${this.renderWaiting()} ${this.renderConversations()}`
        : html`<div class="grid">
            <div>${this.renderWaiting()} ${this.renderDecisions()}</div>
            ${this.renderConversations()} ${this.renderNotes()}
          </div>`
    }`;
  }
}

customElements.define("tk-claude-home", TkClaudeHome);
