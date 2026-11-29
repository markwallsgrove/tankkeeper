import { afterEach, describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import { CHAT, PAGE, type ChatStart } from "../src/base";
import "../src/views/claude-home";
import type { TkClaudeHome } from "../src/views/claude-home";
import type { Conversation, Decision, Note } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const notes: Note[] = [
  {
    id: "n1",
    kind: "question",
    topic: "Water",
    text: "Is the tap water safe?",
    how_to_resolve: "Test it.",
  },
  {
    id: "n2",
    kind: "assumption",
    topic: "Water",
    text: "The tap water has no chloramine.",
    how_to_resolve: "",
  },
  { id: "n3", kind: "question", topic: "Plants", text: "Which plants melt?", how_to_resolve: "" },
];

function conversation(id: string, name: string, updated: string, source = "panel"): Conversation {
  return { id, source, started: updated, updated, title: name, name, summary: "" };
}

const conversations: Conversation[] = [
  conversation("panel_a", "Algae", "2026-11-27T23:27:00"),
  conversation("panel_b", "Algae", "2026-11-27T21:05:00"),
  conversation("c9", "Cycle check", "2026-11-26T08:00:00", "mcp"),
  conversation("panel_c", "Plants", "2026-11-25T10:00:00"),
  conversation("panel_d", "Lights", "2026-11-24T10:00:00"),
];

function decision(number: number): Decision {
  return {
    number,
    title: `Decision ${String(number)}`,
    date: "2026-11-20",
    status: "current",
    replaced_by: null,
  };
}

const decisions = Array.from({ length: 7 }, (_, index) => decision(index + 1));

function connection(): FakeConnection {
  return new FakeConnection()
    .on("list_notes", { notes })
    .on("list_conversations", { conversations })
    .on("list_decisions", { decisions });
}

async function home(conn: FakeConnection, narrow = false): Promise<TkClaudeHome> {
  const element = mount<TkClaudeHome>("tk-claude-home", { api: new TankkeeperApi(conn), narrow });
  await settle(element);
  return element;
}

function rows(element: Element, selector: string): string[] {
  return findAll(element, selector).map((row) => row.textContent.replace(/\s+/g, " ").trim());
}

function caught<T>(element: Element, type: string): T[] {
  const found: T[] = [];
  element.addEventListener(type, (event) => {
    found.push((event as CustomEvent<T>).detail);
  });
  return found;
}

describe("tk-claude-home", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("asks what the owner would like to know, and opens the chat with what they ask", async () => {
    const element = await home(connection());
    const chats = caught<ChatStart>(element, CHAT);

    expect(find(element, "h2").textContent).toBe("What would you like to know?");
    const input = find(element, "form.ask input") as HTMLInputElement;
    input.value = "  Why is the water cloudy?  ";
    input.dispatchEvent(new Event("input"));
    find(element, "form.ask").dispatchEvent(new Event("submit", { cancelable: true }));
    await settle(element);

    expect(chats).toEqual([{ kind: "ask", id: "Why is the water cloudy?" }]);
    expect(input.value).toBe("");
  });

  it("asks nothing when the box is empty", async () => {
    const element = await home(connection());
    const chats = caught<ChatStart>(element, CHAT);

    find(element, "form.ask").dispatchEvent(new Event("submit", { cancelable: true }));

    expect(chats).toEqual([]);
  });

  it("asks a suggested question with one click", async () => {
    const element = await home(connection());
    const chats = caught<ChatStart>(element, CHAT);

    expect(findAll(element, "button.suggestion").length).toBe(3);
    const first = find(element, "button.suggestion");
    first.click();

    expect(chats).toEqual([{ kind: "ask", id: first.textContent.trim() }]);
  });

  it("lists the open questions as waiting for the owner, and answers one in the chat", async () => {
    const element = await home(connection());
    const chats = caught<ChatStart>(element, CHAT);

    expect(rows(element, ".waiting li")).toEqual([
      "Is the tap water safe? Water Answer",
      "Which plants melt? Plants Answer",
    ]);
    find(element, ".waiting li button.answer").click();

    expect(chats).toEqual([{ kind: "note", id: "n1" }]);
  });

  it("says when nothing is waiting", async () => {
    const element = await home(connection().on("list_notes", { notes: [notes[1]] }));

    expect(text(find(element, ".waiting"))).toContain("Nothing is waiting for you.");
  });

  it("lists the newest conversations with the time to the minute, and goes on with one", async () => {
    const conn = connection();
    const element = await home(conn);
    const chats = caught<ChatStart>(element, CHAT);

    expect(conn.last("list_conversations").args).toEqual({ limit: 5 });
    expect(rows(element, ".conversations li")).toEqual([
      "Algae 2026-11-27 23:27",
      "Algae 2026-11-27 21:05",
      "Cycle check 2026-11-26 08:00, via Claude (MCP)",
      "Plants 2026-11-25 10:00",
      "Lights 2026-11-24 10:00",
    ]);
    find(element, '.conversations li[data-id="panel_b"] button').click();

    expect(chats).toEqual([{ kind: "resume", id: "panel_b" }]);
  });

  it("lists the newest decisions by their four-digit number", async () => {
    const element = await home(connection());

    expect(rows(element, ".decisions li")).toEqual([
      "0007 Decision 7",
      "0006 Decision 6",
      "0005 Decision 5",
      "0004 Decision 4",
      "0003 Decision 3",
    ]);
    expect(text(find(element, ".decisions h3"))).toBe("Decisions 7");
  });

  it("counts the notes and groups them by topic", async () => {
    const element = await home(connection());

    expect(rows(element, ".notes .chip")).toEqual(["2 questions", "1 assumption"]);
    expect(rows(element, ".notes li")).toEqual([
      "Water 1 question, 1 assumption",
      "Plants 1 question",
    ]);
  });

  it.each<[string, string]>([
    [".decisions button.all", "decisions"],
    [".conversations button.all", "conversations"],
    [".notes button.all", "notes"],
  ])("opens the full page from %s", async (selector, page) => {
    const element = await home(connection());
    const pages = caught<string>(element, PAGE);

    find(element, selector).click();

    expect(pages).toEqual([page]);
  });

  it("shows only the current decisions", async () => {
    const element = await home(
      connection().on("list_decisions", {
        decisions: [
          decision(1),
          { ...decision(2), status: "replaced", replaced_by: 3 },
          decision(3),
        ],
      }),
    );

    expect(rows(element, ".decisions li")).toEqual(["0003 Decision 3", "0001 Decision 1"]);
    expect(text(find(element, ".decisions h3"))).toBe("Decisions 2");
  });

  it("shows only the ask box, what is waiting and three recent conversations on a phone", async () => {
    const conn = connection();
    const element = await home(conn, true);
    expect(conn.types()).not.toContain("tankkeeper/list_decisions");

    expect(findAll(element, ".decisions, .notes")).toEqual([]);
    expect(findAll(element, ".conversations li").length).toBe(3);
    expect(findAll(element, ".waiting li").length).toBe(2);
  });

  it("shows why the page could not load", async () => {
    const element = await home(
      connection().fail("list_notes", "not_loaded", "TankKeeper is not loaded"),
    );

    expect(find(element, ".error").textContent).toBe("TankKeeper is not loaded");
  });
});
