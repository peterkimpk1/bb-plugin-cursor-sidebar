import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { checkedLabel, DecisionCard, Empty, UndeliveredCard } from "./DecisionCards";
import { isSettledDelivery } from "./decision-delivery";
import { FlatThreadList } from "./FlatThreadList";
import type { TreeContext } from "./ThreadTree";
import type { Decisions } from "./useDecisions";
import {
  WAITING_KINDS,
  WAITING_LABEL,
  shownKind,
  waitingCounts,
  type WaitingItem,
  type WaitingKind,
} from "./waiting";

/**
 * Everything that waits on you, by the action it needs: Reply, Fix, Approve,
 * Decide. One row of filters names each action with its count; it appears only
 * when more than one action has something waiting, so a quiet Inbox has no
 * controls at all.
 */
export function InboxView({
  items,
  decisions,
  ctx,
  contextOf,
}: {
  items: readonly WaitingItem[];
  decisions: Decisions;
  /** A context whose rows speak only for themselves: no subtree status, no drag. */
  ctx: TreeContext;
  contextOf: (thread: PluginSidebarThread) => string | null;
}) {
  const { state, refresh } = decisions;
  const [picked, setPicked] = useState<WaitingKind | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Opening the Inbox reads past the shared poll, so it starts current.
  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  const counts = waitingCounts(items);
  const kind = shownKind(picked, counts);
  const present = WAITING_KINDS.filter((entry) => counts[entry] > 0);
  const shown = kind === null ? items : items.filter((item) => item.kind === kind);
  const reload = () => {
    setRefreshing(true);
    void refresh(true).finally(() => setRefreshing(false));
  };
  const unreadProjects = state.status === "ready" ? state.projects.filter((project) => project.error !== null) : [];

  return (
    <div className="flex flex-col" data-inbox="">
      <div className="flex min-h-7 items-center gap-1 pb-1 pl-1.5 pr-1">
        {present.length > 1 ? (
          <div role="group" aria-label="Show one action" className="flex min-w-0 flex-1 flex-wrap gap-1">
            <FilterChip label="All" count={counts.all} pressed={kind === null} onPress={() => setPicked(null)} />
            {present.map((entry) => (
              <FilterChip
                key={entry}
                label={WAITING_LABEL[entry]}
                count={counts[entry]}
                pressed={kind === entry}
                urgent={(entry === "decide" || entry === "approve") && hasOverdue(items, entry)}
                onPress={() => setPicked(kind === entry ? null : entry)}
              />
            ))}
          </div>
        ) : (
          <span aria-live="polite" className="min-w-0 flex-1 truncate pl-1.5 text-xs font-medium text-[color:var(--bbs-text-secondary)]">
            {counts.all === 0 ? "Nothing waiting on you" : `${counts.all} waiting on you`}
          </span>
        )}
        <button
          type="button"
          aria-label="Refresh the Inbox"
          title="Refresh the Inbox"
          disabled={refreshing}
          onClick={reload}
          className="flex size-6 shrink-0 items-center justify-center self-start rounded text-[color:var(--bbs-text-secondary)] hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring disabled:opacity-50 max-md:size-9 pointer-coarse:size-9"
        >
          <Icon name="RotateCcw" className={cn("size-3.5", refreshing && "animate-spin motion-reduce:animate-none")} />
        </button>
      </div>

      {state.status === "ready" && state.refreshError !== null ? (
        <Note title={state.refreshError}>Couldn’t refresh decisions; showing the list from {checkedLabel(state.checkedAt)}. It retries on its own.</Note>
      ) : null}
      {unreadProjects.map((project) => (
        <Note key={project.projectId} title={project.error ?? undefined}>
          Couldn’t read {project.name}’s decisions just now. It retries on its own.
        </Note>
      ))}

      {counts.all === 0 ? (
        <Empty
          icon="CircleCheck"
          title="Nothing is waiting on you"
          detail="Runs that ask you something, failed runs you haven’t opened, and tasks labelled decision or approval show up here."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {WAITING_KINDS.filter((entry) => kind === null || entry === kind).map((entry) => {
            const group = shown.filter((item) => item.kind === entry);
            if (group.length === 0) return null;
            return (
              <section key={entry} aria-label={WAITING_LABEL[entry]} data-inbox-kind={entry} className="flex flex-col">
                {kind === null && present.length > 1 ? (
                  <h3 className="cs-heading flex min-h-7 items-center gap-1.5 py-1 pl-3 pr-2 text-xs font-medium text-[color:var(--bbs-text-secondary)]">
                    {WAITING_LABEL[entry]}
                    <span className="tabular-nums opacity-70">{group.length}</span>
                  </h3>
                ) : null}
                <WaitingGroup items={group} decisions={decisions} ctx={ctx} contextOf={contextOf} />
              </section>
            );
          })}
        </div>
      )}

      {state.status === "loading" ? <Note>Reading decisions…</Note> : null}
      {state.status === "unavailable" ? <Note>Decisions and approvals need the Opsdesk plugin.</Note> : null}
    </div>
  );
}

function hasOverdue(items: readonly WaitingItem[], kind: "decide" | "approve"): boolean {
  return items.some((item) => item.kind === kind && item.row.isOverdue && !item.row.hasDefaulted);
}

function FilterChip({
  label,
  count,
  pressed,
  urgent = false,
  onPress,
}: {
  label: string;
  count: number;
  pressed: boolean;
  urgent?: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={`${label}: ${count}${urgent ? ", some overdue" : ""}`}
      onClick={onPress}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs font-medium transition-colors duration-150 ease-out motion-reduce:transition-none max-md:h-8 pointer-coarse:h-8",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
        pressed
          ? "bg-sidebar-accent text-sidebar-foreground"
          : "text-[color:var(--bbs-text-secondary)] hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90",
      )}
    >
      {label}
      <span aria-hidden="true" className={cn("tabular-nums", urgent ? "text-destructive" : "opacity-70")}>
        {count}
      </span>
    </button>
  );
}

function Note({ children, title }: { children: ReactNode; title?: string | undefined }) {
  return (
    <p role="status" title={title} className="px-3 pb-1 text-2xs leading-4 text-[color:var(--bbs-text-secondary)]">
      {children}
    </p>
  );
}

/**
 * One action's items. Runs list as thread rows; Opsdesk's tasks as cards you
 * answer in place. Consecutive runs share one list so their rows animate together.
 */
function WaitingGroup({
  items,
  decisions,
  ctx,
  contextOf,
}: {
  items: readonly WaitingItem[];
  decisions: Decisions;
  ctx: TreeContext;
  contextOf: (thread: PluginSidebarThread) => string | null;
}) {
  const runs = items.flatMap((item) =>
    item.kind === "reply" || (item.kind === "fix" && item.source === "run") ? [item.thread] : [],
  );
  const cards = items.filter((item) => !(item.kind === "reply" || (item.kind === "fix" && item.source === "run")));
  return (
    <>
      {cards.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {cards.map((item) => (
            <TaskCard key={item.id} item={item} decisions={decisions} onNavigate={ctx.onNavigate} />
          ))}
        </ul>
      ) : null}
      {runs.length > 0 ? <FlatThreadList id={`inbox-${items[0]!.kind}`} threads={runs} ctx={ctx} contextOf={contextOf} /> : null}
    </>
  );
}

function TaskCard({ item, decisions, onNavigate }: { item: WaitingItem; decisions: Decisions; onNavigate: () => void }) {
  if (item.kind === "fix" && item.source === "answer") {
    const { answer, projectId } = item;
    return (
      <UndeliveredCard
        item={answer}
        onNavigate={onNavigate}
        onRetry={async () => {
          const delivery = await decisions.retryDelivery(projectId, answer.taskId);
          if (isSettledDelivery(delivery)) toast.success(`${answer.key}: the asking thread has the answer`, { description: answer.title });
        }}
        onLetGo={() => decisions.acknowledgeDelivery(projectId, answer.taskId)}
      />
    );
  }
  if (item.kind !== "approve" && item.kind !== "decide") return null;
  const { row, projectId } = item;
  return (
    <DecisionCard
      row={row}
      onNavigate={onNavigate}
      onAnswer={async (answer) => {
        const delivery = await decisions.answer(projectId, row.taskId, answer);
        const done = `${row.key} ${answer.kind === "dismiss" ? "dismissed" : "answered"}`;
        if (isSettledDelivery(delivery)) toast.success(done, { description: row.title });
        else toast.warning(`${done}, but the asking thread wasn’t told`, { description: row.title });
      }}
      onAnsweredElsewhere={async (note) => {
        await decisions.closeAnsweredElsewhere(projectId, row.taskId, note);
        toast.success(`${row.key} closed as already answered`, { description: row.title });
      }}
    />
  );
}
