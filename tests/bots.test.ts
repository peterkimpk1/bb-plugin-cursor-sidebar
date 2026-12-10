import { describe, expect, test } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { threadOwners } from "../src/bots";

function thread(id: string, parentThreadId: string | null = null, fork = false): PluginSidebarThread {
  return {
    id, title: id, titleFallback: null, projectId: "npi", parentThreadId,
    sectionId: null, originKind: fork ? "fork" : null, originPluginId: null, providerId: "codex",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "none", indicatorLabel: null, isUnread: false, isPinned: false,
    isArchived: false, environment: null, host: null,
    createdAt: 0, updatedAt: 0, lastReadAt: null, latestAttentionAt: 0,
  };
}

const bindings = [
  { threadId: "X desk", botId: "x" },
  { threadId: "Y desk", botId: "y" },
];

/** An unbound fork of X's desk, nested under an unbound child of Y's desk. */
const forkUnderY = [
  thread("X desk"),
  thread("Y desk"),
  thread("Y child", "Y desk"),
  thread("Fork", "Y child", true),
];

/** Bots Sidebar's resolved owners: binding, else parent, then fork source. */
const resolved = [
  { threadId: "X desk", botId: "x" },
  { threadId: "Y desk", botId: "y" },
  { threadId: "Y child", botId: "y" },
  { threadId: "Fork", botId: "x" },
];

const owners = (threads: PluginSidebarThread[], resolvedOwners?: { threadId: string; botId: string }[] | null) =>
  Object.fromEntries(threadOwners(threads, bindings, resolvedOwners));

describe("threadOwners", () => {
  test("gives an unbound fork of X's thread under an unbound child of Y's desk to X, as Bots Sidebar does", () => {
    expect(owners(forkUnderY, resolved)).toEqual({ "X desk": "x", "Y desk": "y", "Y child": "y", Fork: "x" });
  });

  test("carries a fork's owner down multi-hop parent chains, including threads newer than Bots Sidebar's answer", () => {
    const threads = [
      ...forkUnderY,
      thread("Fork child", "Fork"),
      thread("Fork grandchild", "Fork child"),
      // A fork of the grandchild, nested back under Y's desk.
      thread("Fork of grandchild", "Y desk", true),
    ];
    expect(owners(threads, [...resolved, { threadId: "Fork of grandchild", botId: "x" }])).toMatchObject({
      Fork: "x", "Fork child": "x", "Fork grandchild": "x", "Fork of grandchild": "x",
    });
  });

  test("uses Bots Sidebar's answer for a thread whose parent this list cannot see", () => {
    // The parent is archived, so the feed has no row for it.
    const threads = [...forkUnderY, thread("Orphan", "Archived parent"), thread("Orphan child", "Orphan")];
    expect(owners(threads, [...resolved, { threadId: "Orphan", botId: "x" }])).toMatchObject({ Orphan: "x", "Orphan child": "x" });
  });

  test("keeps local parent links and bindings ahead of an older answer", () => {
    // Moved under X's desk after Bots Sidebar answered; it is not a fork.
    const threads = [...forkUnderY, thread("Moved", "X desk")];
    expect(owners(threads, [...resolved, { threadId: "Moved", botId: "y" }])).toMatchObject({ Moved: "x" });
    // A direct binding wins over any resolved owner.
    const bound = threadOwners(forkUnderY, [...bindings, { threadId: "Fork", botId: "z" }], resolved);
    expect(bound.get("Fork")).toBe("z");
  });

  test("falls back to parent links when Bots Sidebar sends no owners", () => {
    expect(owners(forkUnderY)).toEqual({ "X desk": "x", "Y desk": "y", "Y child": "y", Fork: "y" });
    expect(owners(forkUnderY, null)).toEqual({ "X desk": "x", "Y desk": "y", "Y child": "y", Fork: "y" });
    // A fork missing from the answer, such as one made since, also follows its parent.
    expect(owners(forkUnderY, resolved.filter((row) => row.threadId !== "Fork"))).toMatchObject({ Fork: "y" });
  });

  test("survives a parent cycle", () => {
    expect(owners([thread("A", "B"), thread("B", "A")], [])).toEqual({});
  });
});
