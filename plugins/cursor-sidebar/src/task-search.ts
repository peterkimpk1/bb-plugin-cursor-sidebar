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
/** Tasks' search reads descriptions too, so it returns far more rows than match. */
const SEARCH_LIMIT = 500;
const PROJECTS_TTL_MS = 10 * 60_000;
/** Typing asks once per pause; the same query within this window reuses the answer. */
const ANSWER_TTL_MS = 15_000;
/** Attached threads are read for this many of the shown tasks, in order. */
const THREADS_FOR = SHOWN;

/** The text Tasks searches for: a code or epic as typed, or the longest word of a phrase. */
function searchTextOf(query: TaskQuery): string {
  switch (query.kind) {
    case "code":
      return query.code;
    case "epic":
      return query.letters;
    case "words":
      return [...query.terms].sort((left, right) => right.length - left.length)[0]!;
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

  const read = async (query: TaskQuery): Promise<FindTasksResult> => {
    let list: z.infer<typeof projectSchema>[];
    try {
      list = await listProjects();
    } catch {
      return { available: false, tasks: [], more: 0 };
    }
    const search = searchTextOf(query);
    const rows = await Promise.all(
      list.map(async (project) => {
        try {
          const { tasks } = await call(
            "listTasks",
            { projectId: project.id, search, limit: SEARCH_LIMIT },
            z.object({ tasks: z.array(taskSchema) }),
          );
          return tasks;
        } catch {
          // One busy or broken project hides only its own tasks.
          return [];
        }
      }),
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
