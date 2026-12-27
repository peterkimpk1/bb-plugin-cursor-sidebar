/**
 * Auto: while it is on, the Inbox takes the first answer for you. It runs on
 * the server, so it works with no BB window open and answers each ask once.
 *
 * What it takes: the default of a decision that names one and, unless
 * `questions` is off, the first option of every question a run asks. With `approvals` on it also approves
 * what `reservedApproval` lets through. What it never touches: taste
 * sign-offs in any form, commands and permissions a run asks for, merges,
 * failed runs, and any ask with no first answer to take. The run is always
 * told the pick was automatic, so it is never read as the owner's own words.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { DecisionAnswer, DecisionDelivery, DecisionRow, DecisionsResult } from "./decisions-bridge";
import { acceptsRisk, asksForReview, asksForTaste, reservedApproval, waitsForAnswer } from "./inbox-auto-rules";
import { toAsk, type AskResolution } from "./inbox-model";

/** What was asked, kept with the answer: by the time the owner looks, the run or the task has moved on. */
const askedSchema = z.union([
  z.object({ kind: z.literal("task"), request: z.string() }),
  /** Auto took the first option of each. */
  z.object({
    kind: z.literal("questions"),
    questions: z.array(z.object({ prompt: z.string(), options: z.array(z.object({ label: z.string(), description: z.string().nullable() })) })),
  }),
]);
type Asked = z.infer<typeof askedSchema>;

export const autoPickSchema = z.object({
  at: z.number(),
  /** The run or task that asked. */
  title: z.string(),
  answer: z.string(),
  threadId: z.string().nullable(),
  taskKey: z.string().nullable(),
  /** Null for an answer from before this was kept. */
  asked: askedSchema.nullable().default(null),
});
export type AutoPick = z.infer<typeof autoPickSchema>;

export const inboxAutoSchema = z.object({
  enabled: z.boolean(),
  /** Pick the first option of a run's questions. Off leaves them to an owner who is driving the run. Only counts while enabled. */
  questions: z.boolean().default(true),
  /** Also approve, except taste sign-offs and what is kept for the owner's own words. Only counts while enabled. */
  approvals: z.boolean().default(false),
  /** What it answered lately, newest first. */
  recent: z.array(autoPickSchema),
});
export type InboxAutoState = z.infer<typeof inboxAutoSchema>;
export type InboxAutoChange = { [Switch in "enabled" | "questions" | "approvals"]?: boolean | undefined };

export const AUTO_OFF: InboxAutoState = { enabled: false, questions: true, approvals: false, recent: [] };
/** The list shows a day, and a busy day passes twenty. */
const RECENT_LIMIT = 60;
/**
 * One title answered this often in a day is a script filing it again, not new
 * asks (2026-12-27: one request, 50 times). The next one waits, and an open
 * task is what such a script looks for before it files another.
 */
const REPEAT_LIMIT = 3;
const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A longer request is cut here; the task has the rest. */
const REQUEST_LIMIT = 4000;

export const AUTO_NOTE =
  "(Picked automatically: the owner's Inbox is set to take the first answer. This is not the owner's own words, so it does not authorize anything that needs their explicit approval; file an approval task for that.)";

export const AUTO_APPROVED_NOTE =
  "Approved automatically: the owner's Inbox is set to approve everything except taste sign-offs, and nobody read this one. It covers only what this task asks. It does not cover credentials, payments, emails or posts to people, deleting production data, force-pushes or publishing. If this needs one of those, file a new approval with the line `Owner words: required`.";

/** Said of a review, so the asking agent runs it instead of filing the same request again for a person to read. */
export const AUTO_REVIEW_NOTE =
  "Approved automatically: the owner's Inbox allows every extra review of a pull request, by the owner's standing rule of 2026-12-26 (\"No limit on extra reviews\"). That rule is the owner's own words, so run the review and do not file this again. It covers this review and the fixes this task names, nothing else: not shipping with a finding still open, and not a merge.";

/**
 * The first answer to a run's question, or null when Auto must leave it. Every
 * question needs an option to take and room for the note that says who picked.
 * A taste sign-off asked as a question waits like any other.
 */
export function firstAnswer(interaction: unknown): { askId: string; resolution: AskResolution; answer: string; asked: Asked } | null {
  const ask = toAsk(interaction);
  if (ask === null || ask.kind !== "question") return null;
  if (asksForTaste(ask.questions.flatMap((question) => [question.prompt, ...question.options.map((option) => option.label)]))) return null;
  const answers: Record<string, { selected: string[]; freeText: string }> = {};
  const labels: string[] = [];
  for (const question of ask.questions) {
    const first = question.options[0];
    if (first === undefined || !question.allowFreeText) return null;
    answers[question.id] = { selected: [first.value], freeText: AUTO_NOTE };
    labels.push(first.label);
  }
  return {
    askId: ask.id,
    resolution: { kind: "user_answer", answers },
    answer: labels.join("; "),
    asked: {
      kind: "questions",
      questions: ask.questions.map(({ prompt, options }) => ({ prompt, options: options.map(({ label, description }) => ({ label, description })) })),
    },
  };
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
    answer(input: { projectId: string; taskId: string; answer: DecisionAnswer }): Promise<{ ok: boolean; error: string | null; delivery?: DecisionDelivery | null | undefined }>;
    acknowledgeDelivery(input: { projectId: string; taskId: string }): Promise<{ ok: boolean; error: string | null }>;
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

  /** A thread with an open taste sign-off often asks about it in its own questions too, in any words. */
  const awaitsTaste = async (threadId: string): Promise<boolean> => {
    // Read fresh: the sign-off is often filed moments before the question.
    const { projects } = await decisions.list(true);
    return projects.some(({ rows }) => rows.some((row) => row.askerThreadId === threadId && row.kind === "approval" && reservedApproval(row) === "taste"));
  };

  const takesQuestions = () => {
    const { enabled, questions } = read();
    return enabled && questions;
  };

  const onInteraction = async (thread: AskingThread, interaction: unknown) => {
    if (!takesQuestions() || !inInbox(thread)) return;
    const first = firstAnswer(interaction);
    // Asked again after the wait: the switch may have been turned off meanwhile.
    if (first === null || (await awaitsTaste(thread.id)) || !takesQuestions()) return;
    const title = thread.title?.trim() || thread.titleFallback?.trim() || "Untitled thread";
    await take(first.askId, { title, answer: first.answer, threadId: thread.id, taskKey: null, asked: first.asked }, () =>
      sdk.threads.interactions.resolve({ threadId: thread.id, interactionId: first.askId, resolution: first.resolution }),
    );
  };

  const sweepThreads = async () => {
    const threads = await sdk.threads.list({ archived: false });
    for (const thread of threads.filter((candidate) => candidate.hasPendingInteraction)) {
      for (const interaction of await sdk.threads.interactions.list({ threadId: thread.id })) await onInteraction(thread, interaction);
    }
  };

  const isRepeat = (title: string) =>
    read().recent.filter((pick) => pick.taskKey !== null && pick.title === title && now() - pick.at < REPEAT_WINDOW_MS).length >= REPEAT_LIMIT;

  /** With no asking thread on the task there is nobody to tell, so it is not the owner's to fix. */
  const letGo = async (projectId: string, row: DecisionRow) => {
    try {
      const result = await decisions.acknowledgeDelivery({ projectId, taskId: row.taskId });
      if (!result.ok) throw new Error(result.error ?? "Opsdesk did not record it.");
    } catch (cause) {
      warn(`Auto answered ${row.key}, but its answer still shows as not delivered: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const answer = async (projectId: string, row: DecisionRow, said: string, given: DecisionAnswer) => {
    if (tried.has(row.taskId)) return;
    if (isRepeat(row.title)) {
      tried.add(row.taskId);
      warn(`Auto left ${row.key} in the Inbox: it already answered "${row.title}" ${REPEAT_LIMIT} times today.`);
      return;
    }
    const text = (row.request || row.summary).trim();
    const request = text.length > REQUEST_LIMIT ? `${text.slice(0, REQUEST_LIMIT)}…` : text;
    return take(row.taskId, { title: row.title, answer: said, threadId: row.askerThreadId, taskKey: row.key, asked: { kind: "task", request } }, async () => {
      const result = await decisions.answer({ projectId, taskId: row.taskId, answer: given });
      if (!result.ok) throw new Error(result.error ?? "Opsdesk did not record the answer.");
      if (result.delivery?.outcome === "no-asker") await letGo(projectId, row);
    });
  };

  const sweepDecisions = async () => {
    const { projects } = await decisions.list(true);
    for (const { projectId, rows } of projects) {
      for (const row of rows) {
        if (row.kind === "approval") {
          if (!read().approvals || reservedApproval(row) !== null) continue;
          await answer(projectId, row, "Approved", { kind: "approve", note: asksForReview(row.title) ? AUTO_REVIEW_NOTE : AUTO_APPROVED_NOTE });
          continue;
        }
        // One that already went ahead with its default has nothing left to take.
        if (row.defaultPick === null || row.hasDefaulted || waitsForAnswer(row.defaultPick) || asksForTaste([row.title, row.request]) || acceptsRisk(row)) continue;
        const note = `${row.defaultPick} (the default, taken automatically: the owner's Inbox is set to take the first answer)`;
        await answer(projectId, row, row.defaultPick, { kind: "answer", note: note.slice(0, 4000) });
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
    /** Turning any of them on also takes what already waits, in the background. */
    set(change: InboxAutoChange): InboxAutoState {
      const was = read();
      const state = { ...was, enabled: change.enabled ?? was.enabled, questions: change.questions ?? was.questions, approvals: change.approvals ?? was.approvals };
      write(state);
      tried.clear();
      changed();
      if (state.enabled) void sweep();
      return state;
    },
  };
}
