/**
 * How Find ranks BB Tasks against what was typed. Pure: the server feeds it
 * the rows Tasks' own full-text search returned, and it keeps only rows whose
 * key or title answers the query, best first.
 *
 * Three shapes of query, because a factory names its work three ways:
 * - a code, `NM-3651` or `FV-42`: the task with that key, then the task whose
 *   title starts with that slice code;
 * - epic letters, `FV`: the epic itself (`FV: Factory views in BB`), then its
 *   slices (`FV-42: ...`);
 * - words: tasks whose title holds every word.
 * A match only in a description is dropped: those are mentions, not the work.
 */

export const TASK_STATUSES = ["in_progress", "in_review", "todo", "backlog", "done", "canceled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface TaskCandidate {
  id: string;
  key: string;
  title: string;
  status: TaskStatus;
  updatedAt: string;
}

export type TaskQuery =
  | { kind: "code"; code: string }
  | { kind: "epic"; letters: string }
  | { kind: "words"; terms: string[] };

const CODE = /^[a-z]{1,6}-\d+[a-z]?$/i;
const EPIC = /^[a-z]{2,5}$/i;

/** The shape of a query worth sending to Tasks, or null for one too short to mean anything. */
export function taskQueryOf(raw: string): TaskQuery | null {
  const query = raw.trim();
  if (query.length < 2) return null;
  if (CODE.test(query)) return { kind: "code", code: query.toUpperCase() };
  if (EPIC.test(query)) return { kind: "epic", letters: query.toUpperCase() };
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length === 0 ? null : { kind: "words", terms };
}

/** What a title is headed by, e.g. "FV-42" in "FV-42: Attribute forks" or "FV" in "FV: Factory views". */
function leadingCode(title: string): string | null {
  const match = /^([a-z]{1,6}(?:-\d+[a-z]?)?)\s*(?::|\s[-–]\s)/i.exec(title.trim());
  return match ? match[1]!.toUpperCase() : null;
}

/**
 * Lower is better; null drops the row. Ranks 0 and 1 are the thing named,
 * 2 is its family, 3 a title that merely mentions it.
 */
export function taskRank(task: TaskCandidate, query: TaskQuery): number | null {
  const title = task.title.toLowerCase();
  const lead = leadingCode(task.title);
  switch (query.kind) {
    case "code": {
      if (task.key.toUpperCase() === query.code) return 0;
      if (lead === query.code) return 1;
      return title.includes(query.code.toLowerCase()) ? 3 : null;
    }
    case "epic": {
      if (lead === query.letters) return 1;
      if (lead !== null && lead.startsWith(`${query.letters}-`)) return 2;
      return new RegExp(`\\b${query.letters.toLowerCase()}\\b`).test(title) ? 3 : null;
    }
    case "words":
      return query.terms.every((term) => title.includes(term) || task.key.toLowerCase() === term) ? 3 : null;
  }
}

const STATUS_RANK = new Map<TaskStatus, number>(TASK_STATUSES.map((status, index) => [status, index]));

/** Open work before finished work, then the most recently touched. */
function compareWithinRank(left: TaskCandidate, right: TaskCandidate): number {
  return (
    (STATUS_RANK.get(left.status) ?? 9) - (STATUS_RANK.get(right.status) ?? 9) ||
    right.updatedAt.localeCompare(left.updatedAt) ||
    left.key.localeCompare(right.key)
  );
}

/** Every row that answers the query, best first, each task once. */
export function rankTasks<T extends TaskCandidate>(tasks: readonly T[], query: TaskQuery): T[] {
  const seen = new Set<string>();
  const ranked: { task: T; rank: number }[] = [];
  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    const rank = taskRank(task, query);
    if (rank !== null) ranked.push({ task, rank });
  }
  return ranked
    .sort((left, right) => left.rank - right.rank || compareWithinRank(left.task, right.task))
    .map(({ task }) => task);
}
