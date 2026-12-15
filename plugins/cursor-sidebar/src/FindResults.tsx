import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Empty } from "./DecisionCards";
import { FlatThreadList } from "./FlatThreadList";
import type { TaskResult } from "./server";
import { taskQueryOf, type TaskStatus } from "./task-match";
import type { TreeContext } from "./ThreadTree";
import type { TaskSearchState } from "./useTaskSearch";

const STATUS_LABEL: Record<TaskStatus, string> = {
  in_progress: "In progress",
  in_review: "In review",
  todo: "Todo",
  backlog: "Backlog",
  done: "Done",
  canceled: "Canceled",
};

/** A precise query lands on a few tasks; only then is each task's thread list worth the room. */
const THREADS_UNDER_AT_MOST = 3;
const THREADS_PER_TASK = 3;

export function FindResults({
  query,
  threads,
  moreThreads,
  tasks,
  ctx,
  contextOf,
  onOpenThread,
}: {
  query: string;
  threads: readonly PluginSidebarThread[];
  moreThreads: number;
  tasks: TaskSearchState;
  ctx: TreeContext;
  contextOf: (thread: PluginSidebarThread) => string | null;
  onOpenThread: (threadId: string) => void;
}) {
  const trimmed = query.trim();
  const shape = taskQueryOf(trimmed);
  const taskRows = tasks.status === "ready" ? tasks.result.tasks : [];
  const moreTasks = tasks.status === "ready" ? tasks.result.more : 0;
  const tasksPending = tasks.status === "loading";
  // A code or epic letters name work: the tasks come first.
  const tasksFirst = shape !== null && shape.kind !== "words";

  if (threads.length === 0 && taskRows.length === 0 && !tasksPending) {
    return (
      <Empty
        icon="Search"
        title={`Nothing matches “${trimmed}”`}
        detail="Find reads thread titles, projects, bots and parents, and BB Tasks by key (NM-3651), slice code (FV-42), epic letters (FV) or title."
      />
    );
  }

  const threadBlock =
    threads.length > 0 ? (
      <section key="threads" aria-label="Threads" className="flex flex-col">
        <Heading label="Threads" count={threads.length + moreThreads} />
        <FlatThreadList id="find" threads={threads} ctx={ctx} contextOf={contextOf} />
        {moreThreads > 0 ? <More text={`${moreThreads} older ${moreThreads === 1 ? "thread" : "threads"} not shown. Add a word to narrow it.`} /> : null}
      </section>
    ) : null;

  const taskBlock =
    taskRows.length > 0 || tasksPending ? (
      <section key="tasks" aria-label="Tasks" aria-busy={tasksPending} className="flex flex-col">
        <Heading label="Tasks" count={taskRows.length + moreTasks} pending={tasksPending && taskRows.length === 0} />
        <ul className="flex flex-col">
          {taskRows.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              showThreads={taskRows.length <= THREADS_UNDER_AT_MOST}
              ctx={ctx}
              onOpenThread={onOpenThread}
            />
          ))}
        </ul>
        {moreTasks > 0 ? <More text={`${moreTasks} more ${moreTasks === 1 ? "task" : "tasks"} in Tasks.`} /> : null}
      </section>
    ) : null;

  return (
    <div className="flex flex-col gap-2 pt-1" data-find-results="">
      {tasksFirst ? [taskBlock, threadBlock] : [threadBlock, taskBlock]}
    </div>
  );
}

function Heading({ label, count, pending = false }: { label: string; count: number; pending?: boolean }) {
  return (
    <h3 className="cs-heading flex min-h-7 items-center gap-1.5 py-1 pl-3 pr-2 text-xs font-medium text-[color:var(--bbs-text-secondary)]">
      {label}
      {pending ? (
        <Icon name="Loading" aria-label="Searching" className="size-3 animate-spin motion-reduce:animate-none" />
      ) : (
        <span className="tabular-nums opacity-70">{count}</span>
      )}
    </h3>
  );
}

function More({ text }: { text: string }) {
  return <p className="px-3 pt-1 text-2xs text-[color:var(--bbs-text-secondary)]">{text}</p>;
}

/** Opens the task in BB Tasks, the same route Opsdesk and the Inbox link to. */
function taskHref(key: string): string {
  return `/plugins/tasks/tasks/task/${encodeURIComponent(key)}`;
}

function TaskRow({
  task,
  showThreads,
  ctx,
  onOpenThread,
}: {
  task: TaskResult;
  showThreads: boolean;
  ctx: TreeContext;
  onOpenThread: (threadId: string) => void;
}) {
  const finished = task.status === "done" || task.status === "canceled";
  const threads = showThreads ? task.threads.slice(0, THREADS_PER_TASK) : [];
  return (
    <li className="list-none">
      <a
        href={taskHref(task.key)}
        onClick={ctx.onNavigate}
        title={`Open ${task.key} in Tasks`}
        data-task-key={task.key}
        className={cn(
          "cs-row flex min-h-7 flex-col justify-center rounded-md py-1 hover:bg-sidebar-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring max-md:min-h-11 pointer-coarse:min-h-11",
          finished ? "text-[color:var(--bbs-text-secondary)]" : "text-sidebar-foreground/95",
        )}
      >
        <span className="block w-full truncate text-sm leading-5">{task.title}</span>
        <span className="block w-full truncate text-2xs leading-4 text-[color:var(--bbs-text-secondary)]">
          <span translate="no" className="font-mono tabular-nums">{task.key}</span>
          {" · "}
          {STATUS_LABEL[task.status]}
          {task.threads.length > 0 ? ` · ${task.threads.length} ${task.threads.length === 1 ? "thread" : "threads"}` : null}
        </span>
      </a>
      {threads.length > 0 ? (
        <ul className="flex flex-col pb-1">
          {threads.map((thread) => {
            const live = ctx.rawById.get(thread.threadId);
            const title = live?.title?.trim() || thread.title || thread.threadId;
            return (
              <li key={thread.threadId} className="list-none">
                <button
                  type="button"
                  onClick={() => onOpenThread(thread.threadId)}
                  className="cs-row flex w-full items-center gap-1.5 rounded-md py-0.5 text-left text-xs text-[color:var(--bbs-text-secondary)] hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring max-md:min-h-9 pointer-coarse:min-h-9"
                >
                  <Icon name="CornerDownRight" aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{title}</span>
                  {thread.liveStatus === "working" || thread.liveStatus === "starting" ? (
                    <Icon name="Loading" aria-label="Working" className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}
