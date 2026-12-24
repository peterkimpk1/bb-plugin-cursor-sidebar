/**
 * The answer log: every decision, approval and question that was answered,
 * whether the owner did it in the Inbox or in a thread, or Auto did it.
 *
 * Nothing reports an answer as an event. So an ask is remembered while it is
 * open, and once it is no longer open its answer is read back from where it
 * was written: the question's own record in BB, or the comments on the task.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { DecisionRow, DecisionsResult } from "./decisions-bridge";
import { AUTO_NOTE } from "./inbox-auto";
import { toAsk } from "./inbox-model";
import { TASKS_PLUGIN_ID } from "./owner-plugins";
import { withoutShotLinks } from "./task-screenshots";

const askedSchema = z.union([
  z.object({ kind: z.literal("task"), request: z.string() }),
  z.object({
    kind: z.literal("questions"),
    questions: z.array(
      z.object({ prompt: z.string(), options: z.array(z.object({ label: z.string(), description: z.string().nullable(), picked: z.boolean() })) }),
    ),
  }),
]);

export const inboxAnswerSchema = z.object({
  id: z.string(),
  at: z.number(),
  by: z.enum(["owner", "auto"]),
  kind: z.enum(["question", "decision", "approval"]),
  title: z.string(),
  answer: z.string(),
  /** What the asker suggested: the default, the first option, or a yes. Null when it suggested nothing. */
  suggested: z.string().nullable(),
  /** Whether the answer was the suggestion; null when there was none, or the record does not say. */
  followed: z.boolean().nullable(),
  threadId: z.string().nullable(),
  taskKey: z.string().nullable(),
  asked: askedSchema,
});
export type InboxAnswer = z.infer<typeof inboxAnswerSchema>;

export const inboxAnswersSchema = z.object({ days: z.number(), answers: z.array(inboxAnswerSchema) });
export type InboxAnswers = z.infer<typeof inboxAnswersSchema>;

export const ANSWER_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS inbox_answer (
     id          TEXT PRIMARY KEY,
     at          INTEGER NOT NULL,
     json        TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS inbox_open_ask (
     id          TEXT PRIMARY KEY,
     json        TEXT NOT NULL,
     seen_at     INTEGER NOT NULL
   )`,
];

const DAY_MS = 86_400_000;
const SHOWN_DAYS = 21;
const SHOWN_LIMIT = 500;
const KEPT_DAYS = 180;
/** An ask whose answer still cannot be read after this long is given up on. */
const OPEN_DAYS = 7;
const REQUEST_LIMIT = 2_000;

const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

const openAskSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("task"),
    projectId: z.string(),
    taskId: z.string(),
    taskKey: z.string(),
    title: z.string(),
    approval: z.boolean(),
    suggested: z.string().nullable(),
    request: z.string(),
    threadId: z.string().nullable(),
  }),
  z.object({ kind: z.literal("question"), interactionId: z.string(), threadId: z.string(), title: z.string() }),
]);
type OpenAsk = z.infer<typeof openAskSchema>;
type OpenTask = Extract<OpenAsk, { kind: "task" }>;

export const taskCommentSchema = z.object({ id: z.string(), kind: z.string(), body: z.string(), createdAt: z.string() });
type TaskComment = z.infer<typeof taskCommentSchema>;

/** What Opsdesk writes for an answer, and what a thread writes when it was answered there. */
const OWNER_LINE = /^\*\*Peter (approved|declined|decided|already answered this elsewhere)[.:]\*\*\s*/i;
const THREAD_LINE = /^(?:\W*)(?:Decided:|Peter (?:Kim )?(?:explicitly )?(?:answered|approved|declined|decided)\b)\s*/i;
const AUTO_LINE = /approved automatically: the owner's inbox|taken automatically: the owner's inbox/i;

/** The answer recorded on a task; null when no comment holds one. The newest wins. */
export function readTaskAnswer(task: Pick<OpenTask, "approval" | "suggested">, comments: readonly TaskComment[]): Pick<InboxAnswer, "at" | "by" | "answer" | "followed"> | null {
  const written = comments.filter((comment) => comment.kind !== "system").sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const inThread = () => {
    const comment = written.find((entry) => entry.kind !== "user" && (THREAD_LINE.test(entry.body) || OWNER_LINE.test(entry.body)));
    if (comment === undefined) return null;
    const answer = cut(comment.body.replace(/^\W*Decided:\s*/i, "").replaceAll("**", "").split("\n")[0]!.trim(), 400);
    const yes = /\bapproved\b/i.test(answer.slice(0, 80));
    const no = /\b(?:declined|not approved)\b/i.test(answer.slice(0, 80));
    return { at: Date.parse(comment.createdAt), by: "owner" as const, answer, followed: task.approval && yes !== no ? yes : null };
  };
  const comment = written.find((entry) => entry.kind === "user" && OWNER_LINE.test(entry.body));
  if (comment === undefined) return inThread();
  const said = withoutShotLinks(comment.body.replace(OWNER_LINE, ""));
  const verb = OWNER_LINE.exec(comment.body)![1]!.toLowerCase();
  const at = Date.parse(comment.createdAt);
  const by = AUTO_LINE.test(said) ? ("auto" as const) : ("owner" as const);
  if (verb === "already answered this elsewhere") {
    return inThread() ?? { at, by, answer: said.startsWith("Closing the record") || said === "" ? "Answered in a thread" : cut(said, 400), followed: null };
  }
  if (verb === "approved") return { at, by, answer: by === "auto" || said === "" ? "Approved" : cut(`Approved. ${said}`, 400), followed: true };
  if (verb === "declined") return { at, by, answer: said === "" ? "Declined" : cut(`Declined. ${said}`, 400), followed: false };
  const answer = said.replace(/\s*\((?:the default)\b[^]*$/i, "").trim();
  return { at, by, answer: cut(answer, 400), followed: task.suggested === null ? null : /\(the default\b/i.test(said) || said.startsWith("keep") || answer === task.suggested };
}

const resolvedSchema = z.object({
  id: z.string(),
  status: z.string(),
  resolvedAt: z.number().nullable().catch(null),
  payload: z.unknown(),
  resolution: z
    .object({ kind: z.literal("user_answer"), answers: z.record(z.string(), z.object({ selected: z.array(z.string()).catch([]), freeText: z.string().nullish() })) })
    .nullable()
    .catch(null),
});

/** The answer to a run's question; "open" while it waits, null when it ended without one. */
export function readQuestionAnswer(open: { title: string; threadId: string }, interaction: unknown): InboxAnswer | "open" | null {
  const parsed = resolvedSchema.safeParse(interaction);
  if (!parsed.success) return null;
  const { id, status, resolution, resolvedAt, payload } = parsed.data;
  if (status === "pending" || status === "resolving") return "open";
  const ask = toAsk({ id, status: "pending", payload });
  if (ask?.kind !== "question" || resolution === null || resolvedAt === null) return null;
  let by: InboxAnswer["by"] = "owner";
  let followed = true;
  const said: string[] = [];
  const questions = ask.questions.map((question) => {
    const given = resolution.answers[question.id];
    const selected = given?.selected ?? [];
    let words = given?.freeText?.trim() ?? "";
    if (words === AUTO_NOTE) {
      by = "auto";
      words = "";
    }
    const options = question.options.map(({ label, description, value }) => ({ label, description, picked: selected.includes(value) }));
    const labels = options.filter((option) => option.picked).map((option) => option.label);
    if (words !== "" || labels.length !== 1 || options[0]?.picked !== true) followed = false;
    said.push([...labels, ...(words === "" ? [] : [words])].join(": "));
    return { prompt: question.prompt, options };
  });
  const suggested = ask.questions.map((question) => question.options[0]?.label);
  const hasSuggestion = suggested.every((label) => label !== undefined);
  return {
    id,
    at: resolvedAt,
    by,
    kind: "question",
    title: open.title,
    answer: cut(said.filter((part) => part !== "").join("; ") || "No answer given", 400),
    suggested: hasSuggestion ? suggested.join("; ") : null,
    followed: hasSuggestion ? followed : null,
    threadId: open.threadId,
    taskKey: null,
    asked: { kind: "questions", questions },
  };
}

/** Enough of `node:sqlite`'s and better-sqlite3's shared surface. */
interface Db {
  prepare(sql: string): { run(...values: (string | number)[]): unknown; get(...values: (string | number)[]): unknown; all(...values: (string | number)[]): unknown[] };
}

const labelsSchema = z.object({ labels: z.array(z.object({ id: z.string(), name: z.string() })) });
const taskSchema = z.object({ id: z.string(), projectId: z.string(), key: z.string(), title: z.string(), description: z.string().catch(""), status: z.string(), createdAt: z.string(), labelIds: z.array(z.string()) });
const taskPageSchema = z.object({ tasks: z.array(taskSchema), nextCursor: z.string().nullish().transform((cursor) => cursor ?? null) });

export function createInboxAnswers({ sdk, db, warn, now = Date.now }: { sdk: Pick<BbPluginApi["sdk"], "threads" | "plugins">; db: Db; warn(message: string): void; now?: () => number }) {
  let sweeping: Promise<void> | null = null;
  const tasks = <T>(method: string, input: unknown, outputSchema: z.ZodType<T>) => sdk.plugins.callRpc<T>({ pluginId: TASKS_PLUGIN_ID, method, input: input as never, outputSchema });
  const readComments = async (taskId: string) => (await tasks("listComments", { taskId }, z.object({ comments: z.array(taskCommentSchema) }))).comments;

  const remember = (id: string, ask: OpenAsk) =>
    db.prepare(`INSERT INTO inbox_open_ask (id, json, seen_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, seen_at = excluded.seen_at`).run(id, JSON.stringify(ask), now());
  const forget = (id: string) => db.prepare(`DELETE FROM inbox_open_ask WHERE id = ?`).run(id);
  const openAsks = () =>
    (db.prepare(`SELECT id, json, seen_at FROM inbox_open_ask`).all() as { id: string; json: string; seen_at: number }[]).map((row) => ({ id: row.id, seenAt: row.seen_at, ask: openAskSchema.parse(JSON.parse(row.json)) }));
  const save = (answer: InboxAnswer) =>
    db.prepare(`INSERT INTO inbox_answer (id, at, json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, json = excluded.json`).run(answer.id, answer.at, JSON.stringify(answer));

  const taskAnswer = async (task: OpenTask): Promise<InboxAnswer | null> => {
    const read = readTaskAnswer(task, await readComments(task.taskId));
    if (read === null) return null;
    return {
      // A task reopened and answered again is a second answer.
      id: `${task.taskId}:${read.at}`,
      ...read,
      kind: task.approval ? "approval" : "decision",
      title: task.title,
      suggested: task.approval ? "Approve" : task.suggested,
      threadId: task.threadId,
      taskKey: task.taskKey,
      asked: { kind: "task", request: task.request },
    };
  };

  /** Every decision the Inbox reads passes here, so an ask is known before it is answered. */
  const observe = (result: DecisionsResult) => {
    for (const { projectId, rows } of result.projects) {
      for (const row of rows) remember(row.taskId, openTask(projectId, row));
    }
  };

  /** The three weeks before the log existed, read once from the tasks themselves. */
  const backfill = async () => {
    const found: InboxAnswer[] = [];
    const { projects } = await tasks("listProjects", {}, z.object({ projects: z.array(z.object({ id: z.string() })) }));
    for (const project of projects) {
      const { labels } = await tasks("listLabels", { projectId: project.id }, labelsSchema);
      const approval = labels.find((label) => label.name.toLowerCase() === "approval")?.id;
      const decision = labels.find((label) => label.name.toLowerCase() === "decision")?.id;
      const listed = new Map<string, z.infer<typeof taskSchema>>();
      for (const labelId of [approval, decision]) {
        if (labelId === undefined) continue;
        // Oldest pages come first, so stopping early would lose the newest answers.
        for (let cursor: string | null | undefined; cursor !== null; ) {
          const page: z.infer<typeof taskPageSchema> = await tasks("listTasks", { projectId: project.id, labelIds: [labelId], limit: 500, ...(cursor === undefined ? {} : { cursor }) }, taskPageSchema);
          for (const task of page.tasks) if (task.status === "done" && Date.parse(task.createdAt) > now() - SHOWN_DAYS * DAY_MS) listed.set(task.id, task);
          cursor = page.nextCursor;
        }
      }
      const waiting = [...listed.values()];
      while (waiting.length > 0) {
        const read = await Promise.all(
          waiting.splice(0, 5).map((task) =>
            taskAnswer({
              kind: "task",
              projectId: project.id,
              taskId: task.id,
              taskKey: task.key,
              title: task.title.replace(/^(?:decision|approval)\s*:\s*/i, ""),
              approval: approval !== undefined && task.labelIds.includes(approval),
              suggested: /^\W*Default:\W*(.+)$/im.exec(task.description)?.[1]?.trim() ?? null,
              request: cut(task.description.trim(), REQUEST_LIMIT),
              threadId: /^\W*Asker:.*?\b(thr_\w+)/im.exec(task.description)?.[1] ?? null,
            }),
          ),
        );
        found.push(...read.filter((answer) => answer !== null));
      }
    }
    for (const answer of found) save(answer);
  };

  const sweepOnce = async (readDecisions: () => Promise<DecisionsResult>) => {
    if ((db.prepare(`SELECT COUNT(*) AS n FROM inbox_answer`).get() as { n: number }).n === 0) {
      await backfill().catch((cause: unknown) => warn(`The answer log could not read past answers yet: ${String(cause)}`));
    }
    const result = await readDecisions();
    // Only a project that was read says anything about what is no longer open.
    const stillOpen = new Map(result.projects.filter((project) => project.error === null).map((project) => [project.projectId, new Set(project.rows.map((row) => row.taskId))]));
    for (const { id, ask, seenAt } of openAsks()) {
      try {
        if (ask.kind === "question") {
          const answer = readQuestionAnswer(ask, await sdk.threads.interactions.get({ threadId: ask.threadId, interactionId: ask.interactionId }));
          if (answer === "open") continue;
          if (answer !== null) save(answer);
          forget(id);
          continue;
        }
        const open = stillOpen.get(ask.projectId);
        if (open === undefined || open.has(ask.taskId)) continue;
        const answer = await taskAnswer(ask);
        if (answer !== null) save(answer);
        // Closed with no answer yet: a thread may still write it down.
        if (answer !== null || now() - seenAt > DAY_MS) forget(id);
      } catch (cause) {
        if (now() - seenAt > OPEN_DAYS * DAY_MS) forget(id);
        else warn(`The answer log will read ${id} again: ${String(cause)}`);
      }
    }
    db.prepare(`DELETE FROM inbox_answer WHERE at < ?`).run(now() - KEPT_DAYS * DAY_MS);
  };

  return {
    observe,
    onInteraction(thread: { id: string; title: string | null; titleFallback: string | null; visibility: string }, interaction: unknown) {
      const ask = toAsk(interaction);
      if (ask?.kind !== "question" || thread.visibility === "hidden") return;
      remember(ask.id, { kind: "question", interactionId: ask.id, threadId: thread.id, title: thread.title?.trim() || thread.titleFallback?.trim() || "Untitled thread" });
    },
    sweep(readDecisions: () => Promise<DecisionsResult>): Promise<void> {
      sweeping ??= sweepOnce(readDecisions)
        .catch((cause: unknown) => warn(`The answer log could not be updated: ${String(cause)}`))
        .finally(() => {
          sweeping = null;
        });
      return sweeping;
    },
    list(): InboxAnswers {
      const rows = db.prepare(`SELECT json FROM inbox_answer WHERE at > ? ORDER BY at DESC LIMIT ?`).all(now() - SHOWN_DAYS * DAY_MS, SHOWN_LIMIT) as { json: string }[];
      return { days: SHOWN_DAYS, answers: rows.map((row) => inboxAnswerSchema.parse(JSON.parse(row.json))) };
    },
  };
}

function openTask(projectId: string, row: DecisionRow): OpenTask {
  return {
    kind: "task",
    projectId,
    taskId: row.taskId,
    taskKey: row.key,
    title: row.title,
    approval: row.kind === "approval",
    suggested: row.defaultPick,
    request: cut((row.request || row.summary).trim(), REQUEST_LIMIT),
    threadId: row.askerThreadId,
  };
}
