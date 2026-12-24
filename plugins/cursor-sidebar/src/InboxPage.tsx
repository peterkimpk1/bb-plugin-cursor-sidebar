/**
 * The Inbox, full window: everything that waits on you, as a list you triage
 * and an item page you act from. This file is the list and the page's frame;
 * it takes its data and every side effect through `InboxHost`, so the same
 * page renders in BB, in tests and in the demo.
 */
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { AutoPick, InboxAutoChange, InboxAutoState } from "./inbox-auto";
import { InboxItem } from "./InboxItem";
import { agoLabel, itemLine, sweepNotices, type Ask, type AskResolution, type InboxRoute, type MergeMethod, type Tone } from "./inbox-model";
import type { Decisions } from "./useDecisions";
import type { InboxAuto } from "./useInboxAuto";
import { WAITING_KINDS, WAITING_LABEL, waitingCounts, type WaitingItem, type WaitingKind } from "./waiting";

/** Everything the page needs from BB. */
export interface InboxHost {
  go(route: InboxRoute, options?: { replace?: boolean }): void;
  /** BB's full thread view. */
  openThread(threadId: string): void;
  openUrl(url: string): void;
  /** The app route of a task in BB Tasks. */
  taskHref(taskKey: string): string;
  /** The run's conversation, read-only, as tall as its messages; the page scrolls it. */
  Chat: ComponentType<{ threadId: string }>;
  /** Markdown as BB draws a chat message. */
  Markdown: ComponentType<{ content: string; className?: string }>;
  ProviderMark: ComponentType<{ providerId: string; className?: string }>;
  projectName(projectId: string): string | null;
  /** The run's pending interaction, as the page understands it; null when it has none. */
  asks(threadId: string): Promise<Ask | null>;
  resolveAsk(threadId: string, askId: string, resolution: AskResolution): Promise<void>;
  sendMessage(threadId: string, text: string): Promise<void>;
  /** Run a failed turn again. */
  retryRun(threadId: string): Promise<void>;
  markSeen(threadId: string): Promise<void>;
  merge(environmentId: string, method: MergeMethod): Promise<void>;
  notify(tone: "success" | "warning", title: string, description?: string): void;
  now(): number;
}

export function InboxPage({
  route,
  items,
  decisions,
  auto,
  threadsLoading,
  host,
}: {
  route: InboxRoute;
  items: readonly WaitingItem[];
  decisions: Decisions;
  auto: InboxAuto;
  /** BB's thread list has not arrived yet. */
  threadsLoading: boolean;
  host: InboxHost;
}) {
  const settling = threadsLoading || decisions.state.status === "loading";
  if (route.page === "item") {
    return <InboxItem id={route.id} items={items} decisions={decisions} settling={settling} host={host} />;
  }
  return <InboxList kind={route.kind} items={items} decisions={decisions} auto={auto} settling={settling} host={host} />;
}

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-muted-foreground",
  warning: "text-[color:var(--warning-text,var(--attention))]",
  danger: "text-destructive",
  good: "text-[color:var(--success)]",
};

const KIND_ICON: Record<WaitingKind, Parameters<typeof Icon>[0]["name"]> = {
  reply: "MessageSquare",
  fix: "AlertTriangle",
  approve: "CircleCheck",
  merge: "GitMerge",
  decide: "ListTodo",
};

function InboxList({
  kind,
  items,
  decisions,
  auto,
  settling,
  host,
}: {
  kind: WaitingKind | null;
  items: readonly WaitingItem[];
  decisions: Decisions;
  auto: InboxAuto;
  settling: boolean;
  host: InboxHost;
}) {
  const { state, refresh, sweep } = decisions;
  const [refreshing, setRefreshing] = useState(false);
  // Opening the Inbox reads past the shared poll, so it starts current.
  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  const counts = waitingCounts(items);
  const shown = kind === null ? items : items.filter((item) => item.kind === kind);
  const groups = WAITING_KINDS.filter((entry) => kind === null || entry === kind)
    .map((entry) => ({ kind: entry, items: shown.filter((item) => item.kind === entry) }))
    .filter((group) => group.items.length > 0);
  const unreadProjects = state.status === "ready" ? state.projects.filter((project) => project.error !== null) : [];
  const now = host.now();

  // J and K (or the arrows) move through the rows; Enter opens the one in focus.
  const list = useRef<HTMLDivElement>(null);
  const moveFocus = (step: 1 | -1) => {
    const rows = Array.from(list.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []);
    if (rows.length === 0) return;
    const at = rows.findIndex((row) => row === document.activeElement);
    const target = rows[at === -1 ? (step === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step))];
    target?.focus();
  };
  const keys = useRef(moveFocus);
  keys.current = moveFocus;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [role=dialog], [role=menu]") !== null)) return;
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        keys.current(1);
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        keys.current(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground" data-inbox-page="">
      <header className="shrink-0 border-b border-border">
        <div className="mx-auto w-full max-w-6xl px-6 pt-5 max-md:px-4">
          <div className="flex items-center gap-3">
            <h1 aria-live="polite" className="min-w-0 truncate text-xl font-semibold tracking-tight">
              {counts.all === 0 ? (settling ? "Reading the Inbox…" : "Nothing waiting on you") : `${counts.all} waiting on you`}
            </h1>
            <p className="min-w-0 flex-1 truncate text-sm text-destructive">{counts.overdue > 0 ? `${counts.overdue} overdue` : ""}</p>
            {/* Nothing shows until the server has said which it is. */}
            {auto.state === null ? null : (
              <Switch
                label="Auto"
                on={auto.state.enabled}
                onChange={(enabled) => auto.set({ enabled })}
                host={host}
                title="Take the default on decisions and the first answer to questions, including those waiting now. Taste sign-offs always wait for you."
              />
            )}
            <button
              type="button"
              aria-label="Refresh the Inbox"
              title="Refresh, and clear decisions you already answered in a thread"
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true);
                // Pressing it is what closes these: opening the page or its timed reads never do.
                void sweep()
                  .then((result) => {
                    for (const notice of sweepNotices(result)) host.notify(notice.tone, notice.title, notice.description);
                  })
                  .finally(() => setRefreshing(false));
              }}
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-md:size-11"
            >
              <Icon name="RotateCcw" aria-hidden="true" className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")} />
            </button>
          </div>
          <nav
            aria-label="Show one action"
            className="cs-inbox-tabs -mb-px flex gap-1 overflow-x-auto pt-3 [scrollbar-width:none] max-md:gap-0 max-md:pr-8 [&::-webkit-scrollbar]:hidden"
          >
            <FilterTab label="All" count={counts.all} current={kind === null} onPress={() => host.go({ page: "list", kind: null })} />
            {WAITING_KINDS.map((entry) => (
              <FilterTab
                key={entry}
                label={WAITING_LABEL[entry]}
                count={counts[entry]}
                current={kind === entry}
                urgent={(entry === "decide" || entry === "approve") && hasOverdue(items, entry)}
                onPress={() => host.go({ page: "list", kind: entry })}
              />
            ))}
          </nav>
        </div>
      </header>

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto" data-inbox-list="">
        <div className="mx-auto w-full max-w-6xl px-6 pb-10 max-md:px-2">
          {state.status === "unavailable" ? <Notice>Decisions and approvals need the Opsdesk plugin. Runs and pull requests still show here.</Notice> : null}
          {state.status === "ready" && state.refreshError !== null ? (
            <Notice title={state.refreshError}>Couldn’t refresh decisions; showing the list from {clock(state.checkedAt)}. It retries on its own.</Notice>
          ) : null}
          {unreadProjects.map((project) => (
            <Notice key={project.projectId} title={project.error ?? undefined}>
              Couldn’t read {project.name}’s decisions just now. It retries on its own.
            </Notice>
          ))}

          {auto.state?.enabled ? (
            <AutoNotice state={auto.state} set={auto.set} host={host} />
          ) : null}

          {shown.length === 0 ? (
            <EmptyList kind={kind} settling={settling} onShowAll={() => host.go({ page: "list", kind: null })} />
          ) : (
            groups.map((group) => (
              <section key={group.kind} aria-label={WAITING_LABEL[group.kind]} data-inbox-kind={group.kind} className="pt-5">
                {kind === null ? (
                  <h2 className="flex items-center gap-2 px-3 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {WAITING_LABEL[group.kind]}
                    <span className="tabular-nums opacity-70">{group.items.length}</span>
                  </h2>
                ) : null}
                <ul className="flex flex-col">
                  {group.items.map((item) => (
                    <InboxRow key={item.id} item={item} now={now} host={host} />
                  ))}
                </ul>
              </section>
            ))
          )}
          {kind === null ? <AutoPicks picks={auto.state?.recent ?? []} now={now} host={host} /> : null}
        </div>
      </div>
    </div>
  );
}

/** A labelled switch that saves on press and says so when it could not. */
function Switch({ label, on, title, onChange, host }: { label: string; on: boolean; title?: string; onChange: (on: boolean) => Promise<void>; host: InboxHost }) {
  const [saving, setSaving] = useState(false);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={saving}
      title={title}
      onClick={() => {
        setSaving(true);
        void onChange(!on)
          .catch((cause: unknown) => host.notify("warning", `“${label}” is still ${on ? "on" : "off"}`, cause instanceof Error ? cause.message : String(cause)))
          .finally(() => setSaving(false));
      }}
      className="inline-flex min-h-8 shrink-0 items-center gap-2 rounded-full px-2.5 text-left text-sm font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-md:min-h-11 max-md:shrink"
    >
      {label}
      <span aria-hidden="true" className={cn("flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors duration-150 ease-out motion-reduce:transition-none", on ? "bg-primary" : "bg-muted-foreground/40")}>
        <span className={cn("size-3 rounded-full bg-background transition-transform duration-150 ease-out motion-reduce:transition-none", on && "translate-x-3")} />
      </span>
    </button>
  );
}

/** What Auto takes now, and the switches that narrow or widen it. */
function AutoNotice({ state, set, host }: { state: InboxAutoState; set: (change: InboxAutoChange) => Promise<void>; host: InboxHost }) {
  const { questions, approvals } = state;
  const takes = ["takes the default on decisions", ...(questions ? ["picks the first option of multiple-choice questions"] : []), ...(approvals ? ["approves"] : [])];
  const waits = [
    ...(questions ? [] : ["multiple-choice questions"]),
    "taste sign-offs",
    "commands",
    "permissions",
    "merges",
    approvals ? "approvals whose title mentions money, credentials, messages, deleting or publishing" : "approvals",
  ];
  return (
    <div role="status" data-inbox-auto-notice="" className="mt-4 flex items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-muted/50 py-2 pl-3 pr-1.5 text-sm text-muted-foreground max-md:flex-col max-md:items-start max-md:pr-3">
      <p className="min-w-0 flex-1">
        {`Auto ${LISTED.format(takes)}. Waiting for you: ${LISTED.format(waits)}.`}
      </p>
      <div className="flex shrink-0 flex-col items-end max-md:-ml-2.5 max-md:items-start">
        <Switch label="Answer multiple choice" on={questions} onChange={(on) => set({ questions: on })} host={host} title="Pick the first option when a run asks a multiple-choice question. Turn it off while you work with a run yourself." />
        <Switch label="Approve all but taste" on={approvals} onChange={(on) => set({ approvals: on })} host={host} title="Also approve approvals, including those waiting now. Taste sign-offs always wait for you." />
      </div>
    </div>
  );
}

const LISTED = new Intl.ListFormat("en", { type: "conjunction" });

const AUTO_PICKS_SHOWN_MS = 24 * 60 * 60_000;

/** What Auto answered in the last day, so a pick made for you is never out of sight. */
function AutoPicks({ picks, now, host }: { picks: readonly AutoPick[]; now: number; host: InboxHost }) {
  const recent = picks.filter((pick) => now - pick.at < AUTO_PICKS_SHOWN_MS);
  if (recent.length === 0) return null;
  const row = "flex w-full items-baseline gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:py-3";
  return (
    <section aria-label="Answered by Auto" data-inbox-auto-picks="" className="pt-5">
      <h2 className="px-3 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Answered by Auto</h2>
      <ul className="flex flex-col">
        {recent.map((pick) => {
          const content = (
            <>
              <span className="min-w-0 max-w-[50%] shrink-0 truncate font-medium">{pick.taskKey === null ? pick.title : `${pick.taskKey} ${pick.title}`}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{pick.answer}</span>
              <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{agoLabel(pick.at, now)}</span>
            </>
          );
          const { taskKey, threadId } = pick;
          return (
            <li key={`${pick.at}:${taskKey ?? threadId}`}>
              {taskKey !== null ? (
                <a href={host.taskHref(taskKey)} className={row}>
                  {content}
                </a>
              ) : (
                <button type="button" className={row} onClick={() => threadId !== null && host.openThread(threadId)}>
                  {content}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function hasOverdue(items: readonly WaitingItem[], kind: "decide" | "approve"): boolean {
  return items.some((item) => item.kind === kind && item.row.isOverdue && !item.row.hasDefaulted);
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function FilterTab({
  label,
  count,
  current,
  urgent = false,
  onPress,
}: {
  label: string;
  count: number;
  current: boolean;
  urgent?: boolean;
  onPress: () => void;
}) {
  // The strip scrolls sideways on a phone; the tab you are on stays in view.
  const intoView = useCallback((node: HTMLButtonElement | null) => node?.scrollIntoView?.({ block: "nearest", inline: "nearest" }), []);
  return (
    <button
      type="button"
      ref={current ? intoView : undefined}
      aria-current={current ? "page" : undefined}
      aria-label={`${label}: ${count}${urgent ? ", some overdue" : ""}`}
      onClick={onPress}
      className={cn(
        "inline-flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium transition-colors duration-150 ease-out motion-reduce:transition-none max-md:h-11",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        current ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
        // On a phone the strip has no room for tabs with nothing in them.
        count === 0 && !current && "opacity-60 max-md:hidden",
      )}
    >
      {label}
      {count > 0 ? (
        <span aria-hidden="true" className={cn("text-xs tabular-nums", urgent ? "text-destructive" : "text-muted-foreground")}>
          {count}
        </span>
      ) : null}
    </button>
  );
}

function Notice({ children, title }: { children: ReactNode; title?: string | undefined }) {
  return (
    <p role="status" title={title} className="mt-4 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
      {children}
    </p>
  );
}

function EmptyList({ kind, settling, onShowAll }: { kind: WaitingKind | null; settling: boolean; onShowAll: () => void }) {
  if (settling) {
    return (
      <p role="status" className="px-3 pt-10 text-center text-sm text-muted-foreground">
        Reading what waits on you…
      </p>
    );
  }
  return (
    <div className="flex flex-col items-center px-4 pt-20 text-center" data-inbox-empty="">
      <span className="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon name="CircleCheck" aria-hidden="true" className="size-5" />
      </span>
      <h2 className="text-base font-semibold">{kind === null ? "Nothing is waiting on you" : `Nothing to ${WAITING_LABEL[kind].toLowerCase()}`}</h2>
      <p className="mt-1.5 max-w-md text-sm leading-6 text-muted-foreground">
        Runs that ask you something, failed runs you haven’t opened, pull requests ready to merge, and tasks labelled decision or approval show up here.
      </p>
      {kind !== null ? (
        <button
          type="button"
          onClick={onShowAll}
          className="mt-4 inline-flex h-9 items-center rounded-full border border-border px-4 text-sm font-medium hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Show everything
        </button>
      ) : null}
    </div>
  );
}

/**
 * One row: where it comes from, what it is, what it waits for, and how long.
 * The whole row opens the item; nothing is answered from the list, so a
 * decision is never made without its page in front of you.
 */
function InboxRow({ item, now, host }: { item: WaitingItem; now: number; host: InboxHost }) {
  const line = itemLine(item);
  const thread = "thread" in item ? item.thread : null;
  const project = thread !== null ? host.projectName(thread.projectId) : "projectId" in item ? host.projectName(item.projectId) : null;
  const urgent = line.noteTone === "danger";
  return (
    <li>
      <button
        type="button"
        data-inbox-row={item.id}
        onClick={() => host.go({ page: "item", id: item.id })}
        className={cn(
          "cs-inbox-row group grid w-full items-center gap-x-3 rounded-lg px-3 py-2.5 text-left text-sm max-md:py-3 transition-colors duration-150 ease-out hover:bg-state-hover motion-reduce:transition-none",
          "focus-visible:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        )}
      >
        <span className="flex items-center gap-2.5 [grid-area:source]">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              urgent ? "bg-destructive" : line.noteTone === "warning" ? "bg-[var(--warning-text,var(--attention))]" : "bg-transparent",
            )}
          />
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-card text-muted-foreground">
            {thread !== null && item.kind !== "merge" ? (
              <host.ProviderMark providerId={thread.providerId} className="size-3.5" />
            ) : (
              <Icon name={KIND_ICON[item.kind]} aria-hidden="true" className="size-3.5" />
            )}
          </span>
          <span className="min-w-0 truncate font-medium">
            {line.reference !== null ? (
              <span className="font-mono text-[13px] tabular-nums" translate="no">
                {line.reference}
              </span>
            ) : (
              (project ?? "Run")
            )}
          </span>
        </span>
        <span className="flex min-w-0 items-baseline gap-2.5 [grid-area:what] max-md:flex-col max-md:items-stretch max-md:gap-0.5">
          <span className="max-w-[62%] shrink-0 truncate font-semibold max-md:line-clamp-2 max-md:max-w-full max-md:shrink max-md:whitespace-normal">{line.title}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground max-md:flex-none">{line.preview}</span>
        </span>
        <span className={cn("truncate text-[13px] [grid-area:note]", TONE_TEXT[line.noteTone])}>{line.note ?? ""}</span>
        <span className="text-right text-[13px] tabular-nums text-muted-foreground [grid-area:when]">
          {line.since === null ? "" : agoLabel(line.since, now)}
        </span>
      </button>
    </li>
  );
}
