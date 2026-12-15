/**
 * Find's task half, on the server: Tasks' own search over every task project,
 * ranked by `task-match.ts`, plus the threads attached to the best few. A
 * plugin's app can only call its own RPC, so this forwards to the Tasks
 * plugin through `bb.sdk.plugins.callRpc`. Tasks stays the owner of what a
 * task is; nothing here writes.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TASKS_PLUGIN_ID } from "./owner-plugins";
import { TASK_STATUSES, rankTasks, taskQueryOf, type TaskQuery } from "./task-match";

type Sdk = BbPluginApi["sdk"];

const taskSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  updatedAt: z.string(),
});
const projectSchema = z.object({ id: z.string(), prefix: z.string(), name: z.string() });
const taskThreadSchema = z.object({
  threadId: z.string(),
  title: z.string(),
  liveStatus: z.enum(["starting", "working", "idle", "completed", "failed"]).catch("idle"),
  updatedAt: z.string().catch(""),
});

export const taskResultSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.enum(TASK_STATUSES),
  projectName: z.string(),
  /** Threads attached to the task with `bb tasks attach`, newest first. */
  threads: z.array(taskThreadSchema),
});
export type TaskResult = z.infer<typeof taskResultSchema>;

export const findTasksResultSchema = z.object({
  /** False when Tasks is not installed or not answering. */
  available: z.boolean(),
  tasks: z.array(taskResultSchema),
  /** Matches past the ones listed. */
  more: z.number().int().nonnegative(),
});
export type FindTasksResult = z.infer<typeof findTasksResultSchema>;

/** How many tasks Find lists; a code or epic query is meant to land on a handful. */
const SHOWN = 8;
const PROJECTS_TTL_MS = 10 * 60_000;
/** Typing asks once per pause; the same query within this window reuses the answer. */
const ANSWER_TTL_MS = 15_000;
/** Attached threads are read for this many of the shown tasks, in order. */
const THREADS_FOR = SHOWN;

/**
 * What Tasks searches for. Its search requires every space-separated term to
 * appear, case-insensitively, in a task's title, description or key, so the
 * text is as narrow as the query allows: epic letters search for the epic's
 * heading (`FV:`) and its slices (`FV-`), never the bare letters that half
 * the board's descriptions contain.
 */
export function searchTextsOf(query: TaskQuery): string[] {
  switch (query.kind) {
    case "code":
      return [query.code];
    case "epic":
      return [`${query.letters}:`, `${query.letters}-`];
    case "words":
      return [query.terms.join(" ")];
  }
}

export function createTaskSearch(sdk: Sdk) {
  let projects: { at: number; list: Promise<z.infer<typeof projectSchema>[]> } | null = null;
  const answers = new Map<string, { at: number; result: Promise<FindTasksResult> }>();

  const call = <T>(method: string, input: unknown, outputSchema: z.ZodType<T>) =>
    sdk.plugins.callRpc<T>({ pluginId: TASKS_PLUGIN_ID, method, input: input as never, outputSchema });

  const listProjects = () => {
    if (projects !== null && Date.now() - projects.at < PROJECTS_TTL_MS) return projects.list;
    const list = call("listProjects", {}, z.object({ projects: z.array(projectSchema) })).then((result) => result.projects);
    const entry = { at: Date.now(), list };
    projects = entry;
    list.catch(() => {
      if (projects === entry) projects = null;
    });
    return list;
  };

  /**
   * Every task one project's search returns. Unpaged, because the ranking
   * keeps only title and key matches, and a page cut by description matches
   * would drop the very task asked for. One busy or broken project hides only
   * its own tasks.
   */
  const readAll = (projectId: string, search: string): Promise<z.infer<typeof taskSchema>[]> =>
    call("listAllTasks", { projectId, search }, z.object({ tasks: z.array(taskSchema) })).then(
      (result) => result.tasks,
      () => [],
    );

  const read = async (query: TaskQuery): Promise<FindTasksResult> => {
    let list: z.infer<typeof projectSchema>[];
    try {
      list = await listProjects();
    } catch {
      return { available: false, tasks: [], more: 0 };
    }
    const searches = searchTextsOf(query);
    const rows = await Promise.all(
      list.flatMap((project) => searches.map((search) => readAll(project.id, search))),
    );
    const ranked = rankTasks(rows.flat(), query);
    const shown = ranked.slice(0, SHOWN);
    const projectName = new Map(list.map((project) => [project.id, project.name]));
    const tasks = await Promise.all(
      shown.map(async (task, index): Promise<TaskResult> => {
        const threads =
          index < THREADS_FOR
            ? await call("listTaskThreads", { taskId: task.id }, z.object({ taskThreads: z.array(taskThreadSchema) })).then(
                (result) => result.taskThreads,
                () => [],
              )
            : [];
        return {
          id: task.id,
          key: task.key,
          title: task.title,
          status: task.status,
          projectName: projectName.get(task.projectId) ?? "",
          threads: [...threads].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
        };
      }),
    );
    return { available: true, tasks, more: Math.max(0, ranked.length - shown.length) };
  };

  return {
    find(raw: string): Promise<FindTasksResult> {
      const query = taskQueryOf(raw);
      if (query === null) return Promise.resolve({ available: true, tasks: [], more: 0 });
      const key = JSON.stringify(query);
      const cached = answers.get(key);
      if (cached !== undefined && Date.now() - cached.at < ANSWER_TTL_MS) return cached.result;
      const result = read(query);
      answers.set(key, { at: Date.now(), result });
      // Keep the cache to recent queries only.
      for (const [old, entry] of answers) if (Date.now() - entry.at >= ANSWER_TTL_MS) answers.delete(old);
      void result.then((value) => {
        if (!value.available) answers.delete(key);
      });
      return result;
    },
  };
}
