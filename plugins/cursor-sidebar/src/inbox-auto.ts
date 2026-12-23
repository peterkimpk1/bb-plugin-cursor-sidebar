/**
 * Auto: while it is on, the Inbox takes the first answer for you. It runs on
 * the server, so it works with no BB window open and answers each ask once.
 *
 * What it takes: the first option of every question a run asks, and the
 * default of a decision that names one. What it never touches: approvals,
 * commands and permissions a run asks for, merges, failed runs, and any ask
 * with no first answer to take. The run is always told the pick was automatic,
 * so it is never read as the owner's own words.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { DecisionAnswer, DecisionsResult } from "./decisions-bridge";
import { toAsk, type AskResolution } from "./inbox-model";

export const autoPickSchema = z.object({
  at: z.number(),
  /** The run or task that asked. */
  title: z.string(),
  answer: z.string(),
  threadId: z.string().nullable(),
  taskKey: z.string().nullable(),
});
export type AutoPick = z.infer<typeof autoPickSchema>;

export const inboxAutoSchema = z.object({
  enabled: z.boolean(),
  /** What it answered lately, newest first. */
  recent: z.array(autoPickSchema),
});
export type InboxAutoState = z.infer<typeof inboxAutoSchema>;

export const AUTO_OFF: InboxAutoState = { enabled: false, recent: [] };
const RECENT_LIMIT = 20;

export const AUTO_NOTE =
  "(Picked automatically: the owner's Inbox is set to take the first answer. This is not the owner's own words, so it does not authorize anything that needs their explicit approval; file an approval task for that.)";

/**
 * The first answer to a run's question, or null when Auto must leave it. Every
 * question needs an option to take and room for the note that says who picked.
 */
export function firstAnswer(interaction: unknown): { askId: string; resolution: AskResolution; answer: string } | null {
  const ask = toAsk(interaction);
  if (ask === null || ask.kind !== "question") return null;
  const answers: Record<string, { selected: string[]; freeText: string }> = {};
  const labels: string[] = [];
  for (const question of ask.questions) {
    const first = question.options[0];
    if (first === undefined || !question.allowFreeText) return null;
    answers[question.id] = { selected: [first.value], freeText: AUTO_NOTE };
    labels.push(first.label);
  }
  return { askId: ask.id, resolution: { kind: "user_answer", answers }, answer: labels.join("; ") };
}

interface AskingThread {
  id: string;
  title: string | null;
  titleFallback: string | null;
  archivedAt: number | null;
  visibility: string;
}

const inInbox = (thread: AskingThread) => thread.archivedAt === null && thread.visibility !== "hidden";

export function createInboxAuto({
  sdk,
  decisions,
  read,
  write,
  changed,
  warn,
  now = Date.now,
}: {
  sdk: Pick<BbPluginApi["sdk"], "threads">;
  decisions: {
    list(fresh: boolean): Promise<DecisionsResult>;
    answer(input: { projectId: string; taskId: string; answer: DecisionAnswer }): Promise<{ ok: boolean; error: string | null }>;
  };
  read(): InboxAutoState;
  write(state: InboxAutoState): void;
  changed(): void;
  warn(message: string): void;
  now?: () => number;
}) {
  // Each ask is tried once. One that fails stays in the Inbox for the owner,
  // since an answer that errored may still have arrived.
  const tried = new Set<string>();
  let sweeping: Promise<void> | null = null;

  const take = async (id: string, pick: Omit<AutoPick, "at">, send: () => Promise<unknown>) => {
    if (tried.has(id) || !read().enabled) return;
    tried.add(id);
    try {
      await send();
    } catch (cause) {
      warn(`Auto left "${pick.title}" in the Inbox: ${cause instanceof Error ? cause.message : String(cause)}`);
      return;
    }
    const state = read();
    write({ ...state, recent: [{ at: now(), ...pick }, ...state.recent].slice(0, RECENT_LIMIT) });
    changed();
  };

  const onInteraction = async (thread: AskingThread, interaction: unknown) => {
    if (!inInbox(thread)) return;
    const first = firstAnswer(interaction);
    if (first === null) return;
    const title = thread.title?.trim() || thread.titleFallback?.trim() || "Untitled thread";
    await take(first.askId, { title, answer: first.answer, threadId: thread.id, taskKey: null }, () =>
      sdk.threads.interactions.resolve({ threadId: thread.id, interactionId: first.askId, resolution: first.resolution }),
    );
  };

  const sweepThreads = async () => {
    const threads = await sdk.threads.list({ archived: false });
    for (const thread of threads.filter((candidate) => candidate.hasPendingInteraction)) {
      for (const interaction of await sdk.threads.interactions.list({ threadId: thread.id })) await onInteraction(thread, interaction);
    }
  };

  const sweepDecisions = async () => {
    const { projects } = await decisions.list(true);
    for (const { projectId, rows } of projects) {
      for (const row of rows) {
        // One that already went ahead with its default has nothing left to take.
        if (row.kind !== "decision" || row.defaultPick === null || row.hasDefaulted) continue;
        const note = `${row.defaultPick} (the default, taken automatically: the owner's Inbox is set to take the first answer)`;
        await take(row.taskId, { title: row.title, answer: row.defaultPick, threadId: row.askerThreadId, taskKey: row.key }, async () => {
          const result = await decisions.answer({ projectId, taskId: row.taskId, answer: { kind: "answer", note: note.slice(0, 4000) } });
          if (!result.ok) throw new Error(result.error ?? "Opsdesk did not record the answer.");
        });
      }
    }
  };

  /** Everything waiting now. Decisions have no event, and a restart can miss a question. */
  const sweep = (): Promise<void> => {
    if (!read().enabled) return Promise.resolve();
    sweeping ??= Promise.allSettled([sweepThreads(), sweepDecisions()])
      .then((results) => {
        for (const result of results) if (result.status === "rejected") warn(`Auto could not read the Inbox: ${String(result.reason)}`);
      })
      .finally(() => {
        sweeping = null;
      });
    return sweeping;
  };

  return {
    state: read,
    onInteraction: async (thread: AskingThread, interaction: unknown) => {
      if (read().enabled) await onInteraction(thread, interaction);
    },
    sweep,
    /** Turning it on also takes what already waits, in the background. */
    set(enabled: boolean): InboxAutoState {
      const state = { ...read(), enabled };
      write(state);
      tried.clear();
      changed();
      if (enabled) void sweep();
      return state;
    },
  };
}
