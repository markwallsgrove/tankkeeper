import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { errorMessage, isNotFound, type TankkeeperApi } from "../api";
import { TkView, shared, type ActionPlace, type ChatStart } from "../base";
import { CHATS, CHAT_PLUS, CHECK, CLOSE, SEND, UNDO, iconButton, textButton } from "../buttons";
import { changeText, shortTime } from "../format";
import { markdown } from "../markdown";
import { COG, openSettings } from "../settings";
import { PANEL_CHAT, type OpenChat } from "./chat-list";
import "./chat-list";
import type {
  ChatAgent,
  ConversationDetail,
  HistoryEntry,
  Note,
  PhotoCheck,
  Proposal,
  Review,
} from "../types";

export const NO_TANK_AGENT = "TankKeeper's Assist agent is missing. Reload TankKeeper to add it.";
export const NO_AGENT = "Choose the conversation agent the chat uses in TankKeeper's settings.";
/** As many items as one command lists, so an item to discuss is found. */
export const LOOKUP_LIMIT = 200;
export const ITEM_TEXT = 200;
const SAID = new Set(["user", "assistant", "error"]);

interface ChatMessage {
  role: string;
  text: string;
  /** Its place in the saved conversation, which a search match names. */
  index?: number;
}

/** A conversation id for a new chat. It is not a ULID, so Home Assistant keeps it after its chat session ends. */
function newConversationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `panel_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function clip(text: string): string {
  return text.length <= ITEM_TEXT ? text : `${text.slice(0, ITEM_TEXT - 1)}…`;
}

/** The first message about an item, with its text when it is found. */
async function opening(api: TankkeeperApi, start: ChatStart): Promise<string> {
  const { kind, id } = start;
  if (kind === "proposal") {
    const found = await api
      .call<{ proposals: Proposal[] }>("list_proposals", { state: "all", limit: LOOKUP_LIMIT })
      .then((listed) => listed.proposals.find((item) => item.proposal_id === id))
      .catch(() => undefined);
    return found === undefined
      ? `Let's discuss the waiting change ${id}.`
      : `Let's discuss the waiting change "${clip(found.summary)}" (proposal ${id}).`;
  }
  if (kind === "photo") {
    const found = await api
      .call<{ photos: PhotoCheck[] }>("list_photos", { limit: LOOKUP_LIMIT })
      .then((listed) => listed.photos.find((item) => item.id === id)?.summary)
      .catch(() => undefined);
    return found === undefined || found === null
      ? `Let's discuss photo check ${id}.`
      : `Let's discuss what the camera saw: "${clip(found)}" (photo check ${id}).`;
  }
  if (kind === "review") {
    const found = await api
      .call<{ reviews: Review[] }>("get_reviews", { limit: LOOKUP_LIMIT })
      .then((listed) => listed.reviews.find((item) => item.id === id))
      .catch(() => undefined);
    return found === undefined
      ? `Let's discuss review ${id}.`
      : `Let's discuss the review "${clip(found.result)}" (review ${id}).`;
  }
  if (kind === "note") {
    const found = await api
      .call<{ notes: Note[] }>("list_notes", {})
      .then((listed) => listed.notes.find((item) => item.id === id))
      .catch(() => undefined);
    return found === undefined
      ? `Let's discuss note ${id}.`
      : `Let's answer the open question "${clip(found.text)}" (note ${id}).`;
  }
  return "Let's discuss the tank's status now.";
}

/**
 * Chat with the tank's Assist agent. Each chat is a TankKeeper conversation, so it shows in Conversations and can be
 * gone on with. The changes made in it show with Undo, and its waiting changes with Accept and Reject. The owner's
 * chats are listed beside it; chats from Assist or Claude open read only.
 */
export class TkChat extends TkView {
  static override properties = {
    ...TkView.properties,
    start: { attribute: false },
    agent: { state: true },
    messages: { state: true },
    draft: { state: true },
    sending: { state: true },
    changes: { state: true },
    proposals: { state: true },
    readOnly: { state: true },
    listOpen: { state: true },
    found: { state: true },
  };

  static override styles = [
    shared,
    css`
      :host {
        container-type: inline-size;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 0 12px;
        align-items: start;
      }
      .list {
        display: none;
      }
      .list.open {
        display: block;
      }
      @container (min-width: 720px) {
        .layout {
          grid-template-columns: 240px minmax(0, 1fr);
        }
        .list {
          display: block;
          position: sticky;
          top: var(--header-height, 56px);
          max-height: 80vh;
          overflow-y: auto;
        }
        button.chats {
          display: none;
        }
      }
      .message.found {
        outline: 2px solid var(--warning-color, #f4b400);
        outline-offset: 2px;
      }
      .messages {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 12px;
      }
      .message {
        max-width: 85%;
        padding: 6px 12px;
        border-radius: 12px;
        overflow-wrap: anywhere;
      }
      .message.user {
        align-self: flex-end;
        color: var(--text-primary-color, #fff);
        background: var(--primary-color);
      }
      .message.assistant {
        align-self: flex-start;
        background: var(--secondary-background-color);
      }
      .message.error {
        align-self: flex-start;
        color: var(--error-color);
      }
      .message p,
      .message pre {
        margin: 4px 0;
      }
      .message pre {
        overflow-x: auto;
      }
      .message ul,
      .message ol {
        margin: 4px 0;
        padding-left: 20px;
      }
      .message ul {
        list-style: disc;
      }
      .message li {
        padding: 0;
        border: none;
      }
      form.send textarea {
        font: inherit;
        width: 100%;
        box-sizing: border-box;
        min-height: 3em;
        resize: vertical;
      }
    `,
  ];

  declare start: ChatStart | undefined;
  declare agent: ChatAgent | undefined;
  declare messages: ChatMessage[];
  declare draft: string;
  declare sending: boolean;
  declare changes: HistoryEntry[];
  declare proposals: Proposal[];
  declare readOnly: boolean;
  declare listOpen: boolean;
  declare found: number | null;
  private scrollToFound = false;
  private conversationId = newConversationId();
  private recorded = false;
  private resuming = false;
  /** The owner asked from the Claude home page, so the draft is sent once the agent is known. */
  private asking = false;
  private begun = 0;

  constructor() {
    super();
    this.start = undefined;
    this.agent = undefined;
    this.messages = [];
    this.draft = "";
    this.sending = false;
    this.changes = [];
    this.proposals = [];
    this.readOnly = false;
    this.listOpen = false;
    this.found = null;
  }

  protected override reloadOn(): string[] {
    return ["api", "start"];
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("start")) this.begin(this.start);
    super.willUpdate(changed);
  }

  /** Start a chat: a new one, one about an item, or one that goes on with a saved conversation. */
  private begin(start: ChatStart | undefined): void {
    this.begun += 1;
    const resume = start?.kind === "resume";
    this.conversationId = resume ? start.id : newConversationId();
    this.recorded = resume;
    this.resuming = resume;
    this.readOnly = resume && !start.id.startsWith(PANEL_CHAT);
    this.found = null;
    this.scrollToFound = false;
    this.messages = [];
    this.draft = "";
    this.sending = false;
    this.changes = [];
    this.proposals = [];
    this.error = "";
    this.asking = start?.kind === "ask";
    if (start?.kind === "ask") {
      this.draft = start.id;
      return;
    }
    const api = this.api;
    if (start === undefined || resume || api === undefined) return;
    const begun = this.begun;
    void opening(api, start).then((words) => {
      if (begun === this.begun && this.draft === "") this.draft = words;
    });
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const id = this.conversationId;
    // Taken now, so a failed load does not send a later draft.
    const asking = this.asking;
    this.asking = false;
    const [agent, pending, detail] = await Promise.all([
      api.chatAgent(),
      api.call<{ proposals: Proposal[] }>("list_proposals", {
        state: "pending",
        limit: LOOKUP_LIMIT,
      }),
      this.recorded ? this.saved(api, id) : undefined,
    ]);
    return () => {
      this.agent = agent;
      if (asking) void this.send();
      if (detail === null) {
        this.begin(undefined);
        return;
      }
      this.proposals = pending.proposals.filter((item) => item.conversation_id === id);
      this.changes = detail?.changes ?? [];
      if (this.resuming && detail !== undefined) {
        this.resuming = false;
        this.messages = detail.messages
          .map((message, index) => ({ ...message, index }))
          .filter((message) => SAID.has(message.role));
        if (!this.messages.some((message) => message.index === this.found)) {
          this.found = null;
          this.scrollToFound = false;
        }
      }
    };
  }

  /** The saved conversation, or null when it was deleted while the chat went on with it. */
  private async saved(api: TankkeeperApi, id: string): Promise<ConversationDetail | null> {
    try {
      return await api.call<ConversationDetail>("get_conversation", { id });
    } catch (error: unknown) {
      if (!this.resuming && isNotFound(error)) return null;
      throw error;
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated) void this.reload();
  }

  private ready(): string | undefined {
    const agent = this.agent;
    return agent?.ready === true && agent.agent_id !== null ? agent.agent_id : undefined;
  }

  /** Why the chat cannot be used: the tank's own agent is gone, or no agent to pass chat to is chosen. */
  private missing(): string {
    return this.agent?.ready === true ? NO_TANK_AGENT : NO_AGENT;
  }

  private async send(): Promise<void> {
    const api = this.api;
    const agentId = this.ready();
    const words = this.draft.trim();
    if (api === undefined || agentId === undefined || words === "" || this.sending) return;
    const begun = this.begun;
    this.messages = [...this.messages, { role: "user", text: words }];
    this.draft = "";
    this.sending = true;
    let answer: ChatMessage;
    try {
      const result = await api.converse(words, this.conversationId, agentId);
      if (begun !== this.begun) return;
      this.conversationId = result.conversation_id ?? this.conversationId;
      this.recorded = true;
      const speech = result.response.speech?.plain?.speech ?? "";
      answer = {
        role: result.response.response_type === "error" ? "error" : "assistant",
        text: speech,
      };
    } catch (error: unknown) {
      if (begun !== this.begun) return;
      answer = { role: "error", text: errorMessage(error) };
    }
    this.messages = [...this.messages, answer];
    this.sending = false;
    await this.reload();
  }

  private newChat(): void {
    this.begin(undefined);
    void this.reload();
  }

  /** Open a chat from the list, at the message a search matched. */
  private open(chosen: OpenChat): void {
    this.begin({ kind: "resume", id: chosen.id });
    this.found = chosen.index;
    this.scrollToFound = chosen.index !== null;
    this.listOpen = false;
    void this.reload();
  }

  private deleted(id: string): void {
    if (id === this.conversationId) this.newChat();
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (!this.scrollToFound) return;
    const message = this.shadowRoot?.querySelector(".message.found");
    if (message === null || message === undefined) return;
    this.scrollToFound = false;
    message.scrollIntoView({ block: "center" });
  }

  private async act(
    action: (api: TankkeeperApi) => Promise<unknown>,
    place?: ActionPlace,
  ): Promise<void> {
    if (await this.run(action, place)) this.changed();
  }

  private keydown(event: KeyboardEvent): void {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void this.send();
  }

  private renderMessage(message: ChatMessage): TemplateResult {
    const found = message.index !== undefined && message.index === this.found;
    return html`<div
      class="message ${message.role}${found ? " found" : ""}"
      data-index=${message.index ?? nothing}
    >
      ${
        message.role === "assistant"
          ? markdown(message.text, this.api)
          : html`<div class="pre">${message.text}</div>`
      }
    </div>`;
  }

  private renderLinked(): TemplateResult {
    return html`${
      this.changes.length === 0
        ? nothing
        : html`<h3>Changes made in this chat</h3>
            <ul class="changes">
              ${this.changes.map(
                (entry) =>
                  html`<li>
                    <div class="row">
                      <span class="grow">${entry.summary}</span>
                      ${iconButton({
                        icon: UNDO,
                        label: "Undo",
                        className: "undo",
                        disabled: this.busy,
                        onClick: () =>
                          void this.act((api) => api.call("undo_change", { history_id: entry.id })),
                      })}
                    </div>
                    <div class="muted">${shortTime(entry.time)}</div>
                    ${entry.changes.map((change) => html`<div class="muted">${changeText(change)}</div>`)}
                  </li>`,
              )}
            </ul>`
    }
    ${
      this.proposals.length === 0
        ? nothing
        : html`<h3>Waiting for you</h3>
            <ul class="waiting">
              ${this.proposals.map(
                (proposal) =>
                  html`<li data-id=${proposal.proposal_id}>
                    <strong class="pre">${proposal.summary}</strong>
                    <div class="pre">${proposal.reason}</div>
                    ${proposal.changes.map((change) => html`<div class="muted">${changeText(change)}</div>`)}
                    ${this.renderActionError(proposal.proposal_id)}
                    <div class="actions">
                      ${iconButton({
                        icon: CLOSE,
                        label: "Reject",
                        className: "reject",
                        disabled: this.busy,
                        onClick: () =>
                          void this.act((api) => api.reject(proposal.proposal_id), {
                            key: proposal.proposal_id,
                            heading: "Couldn't reject this",
                          }),
                      })}
                      ${iconButton({
                        icon: CHECK,
                        label: "Accept",
                        className: "accept",
                        disabled: this.busy,
                        onClick: () =>
                          void this.act((api) => api.accept(proposal.proposal_id), {
                            key: proposal.proposal_id,
                            heading: "Couldn't accept this",
                          }),
                      })}
                    </div>
                  </li>`,
              )}
            </ul>`
    }`;
  }

  /** The agent the chat goes through, or why there is none, with a button to the settings. */
  private renderAgent(ready: boolean): TemplateResult | typeof nothing {
    const agent = this.agent;
    if (agent === undefined) return nothing;
    if (ready) {
      return html`<p class="muted agent">
        Chatting through ${agent.chat_agent_name ?? agent.chat_agent}
      </p>`;
    }
    return html`<div class="row missing">
      <span class="grow muted">${this.missing()}</span>
      ${textButton({
        icon: COG,
        label: "Open settings",
        className: "open-settings",
        onClick: () => {
          openSettings(this.api?.entryId);
        },
      })}
    </div>`;
  }

  private renderMessages(): TemplateResult {
    return html`<div class="messages">
      ${this.messages.map((message) => this.renderMessage(message))}
      ${this.sending ? html`<div class="muted">Thinking…</div>` : nothing}
    </div>`;
  }

  private renderComposer(): TemplateResult {
    return html`<form
      class="send"
      @submit=${(event: Event) => {
        event.preventDefault();
        void this.send();
      }}
    >
      <textarea
        aria-label="Message"
        placeholder="Ask about the tank"
        .value=${live(this.draft)}
        ?disabled=${this.sending}
        @input=${(event: Event) => {
          this.draft = (event.target as HTMLTextAreaElement).value;
        }}
        @keydown=${(event: KeyboardEvent) => {
          this.keydown(event);
        }}
      ></textarea>
      <div class="row">
        <span class="grow muted">Enter sends, Shift+Enter adds a line.</span>
        ${textButton({
          icon: SEND,
          label: "Send",
          className: "send",
          primary: true,
          type: "submit",
          disabled: this.sending,
        })}
      </div>
    </form>`;
  }

  override render(): TemplateResult {
    const ready = this.ready() !== undefined;
    return html`<div class="layout">
      <aside id="chat-list" class="list card ${this.listOpen ? "open" : ""}">
        <h2>Chats</h2>
        <tk-chat-list
          .api=${this.api}
          .active=${this.conversationId}
          .stamp=${this.version}
          .locked=${this.sending ? this.conversationId : ""}
          @tk-open-chat=${(event: CustomEvent<OpenChat>) => {
            this.open(event.detail);
          }}
          @tk-conversation-deleted=${(event: CustomEvent<string>) => {
            this.deleted(event.detail);
          }}
        ></tk-chat-list>
      </aside>
      <section>
        <div class="row">
          <h2 class="grow">Chat</h2>
          ${textButton({
            icon: CHATS,
            label: "Chats",
            className: "chats",
            controls: "chat-list",
            expanded: this.listOpen,
            onClick: () => {
              this.listOpen = !this.listOpen;
            },
          })}
          ${
            ready
              ? textButton({
                  icon: CHAT_PLUS,
                  label: "New chat",
                  className: "new",
                  disabled: this.sending,
                  onClick: () => {
                    this.newChat();
                  },
                })
              : nothing
          }
        </div>
        ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
        ${this.renderAgent(ready)} ${this.renderMessages()}
        ${
          this.readOnly
            ? html`<p class="muted read-only">
                Read only. Only chats started here in the panel can go on. Start a New chat to ask
                more.
              </p>`
            : ready
              ? this.renderComposer()
              : nothing
        }
        ${this.renderLinked()}
      </section>
    </div>`;
  }
}

customElements.define("tk-chat", TkChat);
