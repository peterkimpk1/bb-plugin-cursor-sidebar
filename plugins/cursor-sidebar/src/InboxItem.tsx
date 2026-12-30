/**
 * One Inbox item, full window: what is waiting and why, the run's conversation
 * when it has one, and the dock that acts on it. Acting moves on to the next
 * item, so a queue is worked through without going back to the list.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { useMediaQuery } from "@/components/ui/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { isSettledDelivery } from "./decision-delivery";
import { InboxDock, type DockPress } from "./InboxDock";
import type { InboxHost } from "./InboxPage";
import {
  dockFor,
  dockQuestion,
  dueNote,
  INBOX_NARROW_QUERY,
  itemLine,
  neighbourOf,
  UNDELIVERED_REASON,
  type Ask,
  type DockAction,
  type Tone,
} from "./inbox-model";
import { noteWithShots } from "./task-screenshots";
import type { Decisions } from "./useDecisions";
import { WAITING_LABEL, type WaitingItem } from "./waiting";

/** Enter is ignored this long after the page opens, so the press that opened it cannot also act on it. */
const ENTER_ARMS_AFTER_MS = 400;
/** A prompt longer than this reads as a paragraph, so it is set as body text, not as a heading. */
const LONG_PROMPT = 180;

type AskState = { status: "none" } | { status: "loading" } | { status: "ready"; ask: Ask | null } | { status: "failed"; reason: string };

function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true'], [role=dialog], [role=menu]") !== null;
}

const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-muted-foreground",
  warning: "text-[color:var(--warning-text,var(--attention))]",
  danger: "text-destructive",
  good: "text-[color:var(--success)]",
};

/** Room kept above an ask too tall to fit, so its first line clears the fade at the top. */
const ASK_CLEARANCE = 24;

/**
 * Opens the page at the ask: scrolled to the end, or to the ask's first line
 * when it is taller than the page. It holds that place while the conversation
 * above loads, until the reader scrolls or presses in it.
 */
function useOpenAtAsk(id: string, shown: boolean) {
  const scroller = useRef<HTMLDivElement>(null);
  const asked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const page = scroller.current;
    const ask = asked.current;
    if (page === null || ask === null || typeof ResizeObserver === "undefined") return;
    const place = () => {
      const top = ask.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
      page.scrollTop = Math.min(page.scrollHeight - page.clientHeight, top - ASK_CLEARANCE);
    };
    const sizes = new ResizeObserver(place);
    sizes.observe(page);
    for (const child of page.children) sizes.observe(child);
    place();
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => {
      sizes.disconnect();
      for (const input of inputs) page.removeEventListener(input, stop);
    };
    for (const input of inputs) page.addEventListener(input, stop, { passive: true });
    return stop;
  }, [id, shown]);
  return { scroller, asked };
}

export function InboxItem({
  id,
  items,
  decisions,
  settling,
  host,
}: {
  id: string;
  items: readonly WaitingItem[];
  decisions: Decisions;
  /** The lists behind the Inbox are still loading, so a missing item may yet appear. */
  settling: boolean;
  host: InboxHost;
}) {
  const item = items.find((candidate) => candidate.id === id);
  const { previous, next } = neighbourOf(items, id);
  const position = items.findIndex((candidate) => candidate.id === id);
  const narrow = useMediaQuery(INBOX_NARROW_QUERY);

  const goTo = useCallback((target: WaitingItem | null) => host.go(target === null ? { page: "list", kind: null } : { page: "item", id: target.id }), [host]);

  // What the run is asking, for a Reply item with a pending interaction.
  const thread = item !== undefined && "thread" in item ? item.thread : null;
  // An approval or a decision has no run of its own; the thread that asked holds its context.
  const chatThreadId = thread?.id ?? (item?.kind === "approve" || item?.kind === "decide" ? item.row.askerThreadId : null);
  const asksAbout = item?.kind === "reply" && thread !== null && thread.hasPendingInteraction ? thread.id : null;
  const asksStamp = thread?.updatedAt ?? 0;
  const [askState, setAskState] = useState<AskState>({ status: "none" });
  useEffect(() => {
    if (asksAbout === null) {
      setAskState({ status: "none" });
      return;
    }
    let live = true;
    setAskState((current) => (current.status === "ready" ? current : { status: "loading" }));
    host.asks(asksAbout).then(
      (ask) => live && setAskState({ status: "ready", ask }),
      (cause: unknown) => live && setAskState({ status: "failed", reason: cause instanceof Error ? cause.message : String(cause) }),
    );
    return () => {
      live = false;
    };
  }, [asksAbout, asksStamp, host]);
  const ask = askState.status === "ready" ? askState.ask : null;

  const spec = useMemo(() => (item === undefined ? null : dockFor(item, ask)), [ask, item]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState<DockAction | null>(null);
  // A new item starts clean: no half-written note, no error from the last one.
  useEffect(() => {
    setFormOpen(null);
    setError(null);
    setBusy(false);
  }, [id]);

  const act = useCallback(
    async (action: DockAction, press: DockPress) => {
      if (item === undefined) return;
      const line = itemLine(item);
      const done = (title: string, tone: "success" | "warning" = "success") => {
        host.notify(tone, title, line.title);
        // Where to go was worked out before the action, while this item was still in the list.
        goTo(next ?? previous);
      };
      if (action.id === "open-thread") {
        if (chatThreadId !== null) host.openThread(chatThreadId);
        return;
      }
      if (action.id === "open-pr") {
        if (item.kind === "merge") host.openUrl(item.request.url);
        return;
      }
      setBusy(true);
      setError(null);
      try {
        switch (action.id) {
          case "allow":
          case "deny": {
            if (thread === null || ask === null) throw new Error("The run is no longer asking.");
            await host.resolveAsk(thread.id, ask.id, action.id === "allow" ? { decision: "allow_once", grantedPermissions: null } : { decision: "deny" });
            done(action.id === "allow" ? "Allowed once" : "Denied");
            break;
          }
          case "pick": {
            const question = dockQuestion(ask);
            if (thread === null || ask === null || question === null || action.value === undefined) throw new Error("The run is no longer asking.");
            await host.resolveAsk(thread.id, ask.id, { kind: "user_answer", answers: { [question.id]: { selected: [action.value] } } });
            done(`Answered: ${action.label}`);
            break;
          }
          case "reply": {
            if (thread === null) throw new Error("This item has no thread to reply to.");
            const question = dockQuestion(ask);
            if (ask !== null && question !== null) {
              await host.resolveAsk(thread.id, ask.id, { kind: "user_answer", answers: { [question.id]: { selected: [], freeText: press.note } } });
              done("Answer sent");
            } else {
              await host.sendMessage(thread.id, press.note);
              done("Reply sent");
            }
            break;
          }
          case "retry-run":
            if (thread === null) throw new Error("This item has no run to retry.");
            await host.retryRun(thread.id);
            done("Retrying the run");
            break;
          case "mark-seen":
            if (thread === null) throw new Error("This item has no thread.");
            await host.markSeen(thread.id);
            done("Marked as seen");
            break;
          case "retry-delivery": {
            if (item.kind !== "fix" || item.source !== "answer") break;
            const delivery = await decisions.retryDelivery(item.projectId, item.answer.taskId);
            if (isSettledDelivery(delivery)) done(`${item.answer.key}: the asking thread has the answer`);
            else throw new Error("The answer still did not reach the asking thread.");
            break;
          }
          case "let-go":
            if (item.kind !== "fix" || item.source !== "answer") break;
            await decisions.acknowledgeDelivery(item.projectId, item.answer.taskId);
            done(`${item.answer.key} let go`);
            break;
          case "approve":
          case "decline":
          case "accept-default":
          case "dismiss":
          case "answer": {
            if (item.kind !== "approve" && item.kind !== "decide") break;
            // Attached first: the asking thread hears of the answer once, with the screenshots already there.
            const shots = press.shots.length === 0 ? [] : await host.attachShots(item.row.taskId, press.shots);
            const answer =
              action.id === "accept-default" || action.id === "dismiss" ? { kind: action.id } : { kind: action.id, note: noteWithShots(press.note, shots) };
            const delivery = await decisions.answer(item.projectId, item.row.taskId, answer);
            const said = `${item.row.key} ${action.id === "dismiss" ? "dismissed" : action.id === "approve" ? "approved" : action.id === "decline" ? "declined" : "answered"}`;
            if (isSettledDelivery(delivery)) done(said);
            else done(`${said}, but the asking thread wasn’t told`, "warning");
            break;
          }
          case "answered-elsewhere":
            if (item.kind !== "approve" && item.kind !== "decide") break;
            await decisions.closeAnsweredElsewhere(item.projectId, item.row.taskId, press.note);
            done(`${item.row.key} closed as already answered`);
            break;
          case "merge":
            if (item.kind !== "merge") break;
            await host.merge(item.request.environmentId, press.method);
            done(`Merged #${item.request.number}`);
            break;
          case "dismiss-merge":
            if (item.kind !== "merge") break;
            await host.dismissMerge(item.request.url);
            done(`#${item.request.number} dismissed`);
            break;
          case "open-task":
            break;
        }
        setFormOpen(null);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    },
    [ask, chatThreadId, decisions, goTo, host, item, next, previous, thread],
  );

  // Enter takes the dock's main action; J and K (or the arrows) walk the queue; Escape steps back.
  const { scroller, asked } = useOpenAtAsk(id, item !== undefined);

  const openedAt = useRef(0);
  useEffect(() => {
    openedAt.current = Date.now();
  }, [id]);
  const keys = useRef({ act, spec, busy, formOpen, next, previous, goTo, host });
  keys.current = { act, spec, busy, formOpen, next, previous, goTo, host };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const now = keys.current;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typingIn(event.target)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (now.formOpen !== null) setFormOpen(null);
        else now.host.go({ page: "list", kind: null });
        return;
      }
      if (now.formOpen !== null) return;
      if (event.key === "j" || event.key === "ArrowDown") {
        if (now.next !== null) {
          event.preventDefault();
          now.goTo(now.next);
        }
      } else if (event.key === "k" || event.key === "ArrowUp") {
        if (now.previous !== null) {
          event.preventDefault();
          now.goTo(now.previous);
        }
      } else if (event.key === "Enter") {
        // A focused button or link takes its own Enter.
        if (event.repeat || (event.target instanceof HTMLElement && event.target.closest("button, a, summary") !== null)) return;
        if (Date.now() - openedAt.current < ENTER_ARMS_AFTER_MS) return;
        const primary = now.spec?.primary ?? null;
        if (primary === null || now.busy) return;
        event.preventDefault();
        if (primary.form !== undefined) setFormOpen(primary);
        else void now.act(primary, { note: "", shots: [], method: "squash" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (item === undefined || spec === null) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground" data-inbox-item="gone">
        {settling ? (
          <p role="status" className="text-sm text-muted-foreground">
            Reading the Inbox…
          </p>
        ) : (
          <>
            <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Icon name="CircleCheck" aria-hidden="true" className="size-5" />
            </span>
            <h1 className="text-base font-semibold">This one is handled</h1>
            <p className="max-w-sm text-sm text-muted-foreground">It no longer waits on you: it was answered, merged or closed, here or somewhere else.</p>
            <div className="flex gap-2 pt-1">
              {items.length > 0 ? (
                <button type="button" className={ACTION_BUTTON} onClick={() => goTo(items[0]!)}>
                  Next in the Inbox
                </button>
              ) : null}
              <button type="button" className={GHOST_BUTTON} onClick={() => goTo(null)}>
                Back to the Inbox
              </button>
            </div>
          </>
        )}
      </div>
    );
  }

  const line = itemLine(item);
  const hasChat = chatThreadId !== null;
  const dockNote =
    askState.status === "loading"
      ? "Reading what it asked…"
      : askState.status === "failed"
        ? "Couldn’t read what it asked. Open the thread to answer."
        : null;

  const stepper = (
    <QueueStepper
      position={position}
      total={items.length}
      onPrevious={previous === null ? null : () => goTo(previous)}
      onNext={next === null ? null : () => goTo(next)}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground" data-inbox-item={item.kind}>
      {narrow ? (
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-1" data-inbox-phone-bar="">
          <BackToList count={items.length} onPress={() => goTo(null)} />
          {stepper}
        </div>
      ) : null}
      <div className="cs-inbox-head shrink-0 overflow-hidden">
        <div className="mx-auto w-full max-w-4xl px-6 pb-2 pt-6 max-md:px-4 max-md:pt-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{KIND_LEAD[item.kind]}</p>
              <h1 className="text-balance text-2xl font-semibold leading-8 tracking-tight max-md:text-xl max-md:leading-7">{line.title}</h1>
            </div>
            {narrow ? null : <div className="pt-4">{stepper}</div>}
          </div>
          <ItemChips item={item} host={host} />
        </div>
      </div>
      {/* One page, read like the chat it comes from: the conversation, then what it needs from you, last and next to the dock. */}
      <div ref={scroller} className="cs-inbox-scroll min-h-0 flex-1 overflow-y-auto" data-inbox-scroll="">
        <div className={cn("mx-auto flex w-full max-w-4xl flex-col", hasChat && "min-h-full justify-end")}>
          {hasChat ? (
            <section aria-label={thread === null ? "The asking thread’s conversation" : "The run’s conversation"} className="px-2 max-md:px-0" data-inbox-chat="">
              <host.Chat threadId={chatThreadId} />
            </section>
          ) : null}
          <div ref={asked} className="px-6 pb-4 pt-2 max-md:px-4" data-inbox-ask="">
            <ItemContext item={item} askState={askState} host={host} />
          </div>
        </div>
      </div>
      <InboxDock
        spec={askState.status === "loading" ? { primary: null, secondary: [], quiet: spec.quiet } : spec}
        busy={busy}
        error={error}
        note={dockNote}
        formOpen={formOpen}
        onFormOpenChange={(action) => {
          setError(null);
          setFormOpen(action);
        }}
        hrefOf={(action) => {
          if (action.id !== "open-task") return null;
          const key = item.kind === "approve" || item.kind === "decide" ? item.row.key : item.kind === "fix" && item.source === "answer" ? item.answer.key : null;
          return key === null ? null : host.taskHref(key);
        }}
        onPress={(action, press) => void act(action, press)}
      />
    </div>
  );
}

const KIND_LEAD: Record<WaitingItem["kind"], string> = {
  reply: "Waiting on your reply",
  fix: "Needs fixing",
  approve: "Waiting on your approval",
  merge: "Ready to merge",
  decide: "Waiting on your decision",
};

const ACTION_BUTTON =
  "inline-flex h-9 items-center rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const GHOST_BUTTON =
  "inline-flex h-9 items-center rounded-full border border-border px-4 text-sm font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const STEP_BUTTON =
  "inline-flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 max-md:size-11";

/** On a phone the sidebar is a drawer and the title bar has no breadcrumb, so the page carries its own way back. */
function BackToList({ count, onPress }: { count: number; onPress: () => void }) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={`Back to the Inbox, ${count} waiting`}
      className="inline-flex h-11 items-center gap-1 rounded-full pl-1.5 pr-3 text-sm font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon name="ChevronLeft" aria-hidden="true" className="size-5 text-muted-foreground" />
      Inbox
      {count > 0 ? (
        <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
    </button>
  );
}

function QueueStepper({
  position,
  total,
  onPrevious,
  onNext,
}: {
  position: number;
  total: number;
  onPrevious: (() => void) | null;
  onNext: (() => void) | null;
}) {
  return (
    <div className="flex shrink-0 items-center gap-0.5" data-inbox-stepper="">
      <span className="pr-1.5 text-xs tabular-nums text-muted-foreground" aria-label={`Item ${position + 1} of ${total}`}>
        {position + 1} of {total}
      </span>
      <button type="button" className={STEP_BUTTON} disabled={onPrevious === null} onClick={() => onPrevious?.()} aria-label="Previous item" title="Previous item (K)" aria-keyshortcuts="K">
        <Icon name="ChevronUp" aria-hidden="true" className="size-4" />
      </button>
      <button type="button" className={STEP_BUTTON} disabled={onNext === null} onClick={() => onNext?.()} aria-label="Next item" title="Next item (J)" aria-keyshortcuts="J">
        <Icon name="ChevronDown" aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

function Chip({ icon, children, tone = "neutral", title }: { icon?: Parameters<typeof Icon>[0]["name"]; children: ReactNode; tone?: Tone; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border px-2.5 text-xs font-medium",
        tone === "neutral" ? "text-foreground" : TONE_TEXT[tone],
      )}
    >
      {icon !== undefined ? <Icon name={icon} aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

function ItemChips({ item, host }: { item: WaitingItem; host: InboxHost }) {
  const line = itemLine(item);
  const thread = "thread" in item ? item.thread : null;
  const project = thread !== null ? host.projectName(thread.projectId) : "projectId" in item ? host.projectName(item.projectId) : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-3" data-inbox-chips="">
      <Chip tone={line.noteTone === "neutral" ? "neutral" : line.noteTone}>{line.note ?? WAITING_LABEL[item.kind]}</Chip>
      {line.reference !== null && item.kind !== "merge" ? (
        <a
          href={host.taskHref(line.reference)}
          title={`Open ${line.reference} in Tasks`}
          translate="no"
          className="inline-flex h-7 items-center rounded-full border border-border px-2.5 font-mono text-xs tabular-nums text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {line.reference}
        </a>
      ) : null}
      {project !== null ? <Chip icon="Folder">{project}</Chip> : null}
      {thread !== null ? (
        <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs font-medium">
          <host.ProviderMark providerId={thread.providerId} className="size-3.5" />
          <span className="truncate">{thread.host?.name ?? "Agent"}</span>
        </span>
      ) : null}
      {thread?.environment?.branchName ? (
        <Chip icon="GitBranch" title={thread.environment.branchName}>
          <span className="font-mono" translate="no">
            {thread.environment.branchName}
          </span>
        </Chip>
      ) : null}
    </div>
  );
}

function Panel({ children, label }: { children: ReactNode; label: string }) {
  return (
    <section aria-label={label} className="mt-2 rounded-xl border border-primary/45 bg-card px-4 py-3.5 text-card-foreground">
      {children}
    </section>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="pb-1 text-xs font-medium text-muted-foreground">{children}</p>;
}

/** What is waiting, in full: the question, the gate, the pull request, or the answer that got lost. */
function ItemContext({ item, askState, host }: { item: WaitingItem; askState: AskState; host: InboxHost }) {
  if (item.kind === "reply") {
    if (askState.status === "loading") {
      return (
        <Panel label="What it asked">
          <p role="status" className="text-sm text-muted-foreground">
            Reading what it asked…
          </p>
        </Panel>
      );
    }
    const ask = askState.status === "ready" ? askState.ask : null;
    if (ask === null) return null;
    if (ask.kind === "approval") {
      return (
        <Panel label="What it asked">
          <Lead>It asks to</Lead>
          <p className="text-base font-medium">{ask.subject}</p>
          {ask.detail !== null ? (
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 font-mono text-[13px] leading-5" translate="no">
              {ask.detail}
            </pre>
          ) : null}
          {ask.reason !== null ? <p className="pt-2 text-sm text-muted-foreground">{ask.reason}</p> : null}
        </Panel>
      );
    }
    if (ask.kind === "question") {
      return (
        <Panel label="What it asked">
          <Lead>{ask.questions.length === 1 ? "It asks" : `It asks ${ask.questions.length} things`}</Lead>
          <div className="flex flex-col gap-3">
            {ask.questions.map((question) => (
              <div key={question.id}>
                <p className={question.prompt.length > LONG_PROMPT ? "text-sm leading-6" : "text-base font-medium leading-6"}>{question.prompt}</p>
                {question.options.length > 0 ? (
                  <ul className="mt-1.5 flex flex-col gap-1">
                    {question.options.map((option) => (
                      <li key={option.value} className="text-sm leading-5">
                        <span className="font-medium">{option.label}</span>
                        {option.description !== null ? <span className="text-muted-foreground">: {option.description}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        </Panel>
      );
    }
    return (
      <Panel label="What it asked">
        <p className="text-base font-medium">{ask.title}</p>
      </Panel>
    );
  }

  if (item.kind === "fix" && item.source === "answer") {
    return (
      <Panel label="What went wrong">
        <Lead>Your answer did not arrive</Lead>
        <p className="text-sm leading-6" title={item.answer.detail ?? undefined}>
          {UNDELIVERED_REASON[item.answer.outcome](item.answer.threadId)}
        </p>
        {item.answer.answer.length > 0 ? (
          <blockquote className="mt-3 border-l-2 border-border pl-3 text-sm leading-6 text-muted-foreground">{item.answer.answer.replace(/\*\*/g, "")}</blockquote>
        ) : null}
      </Panel>
    );
  }

  if (item.kind === "fix") {
    return (
      <Panel label="What went wrong">
        <p className="text-sm leading-6">This run failed while you were away and nobody has opened it since. Its last messages are above.</p>
      </Panel>
    );
  }

  if (item.kind === "merge") {
    const request = item.request;
    return (
      <Panel label="The pull request">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <span className="inline-flex items-center gap-1.5 font-medium text-[color:var(--success)]">
            <Icon name="CircleCheck" aria-hidden="true" className="size-4" />
            {request.checks}
          </span>
          {request.review !== null ? <span className="text-muted-foreground">{request.review}</span> : null}
          {request.headRefName !== null ? (
            <span className="font-mono text-[13px] text-muted-foreground" translate="no">
              {request.headRefName}
              {request.baseRefName !== null ? ` → ${request.baseRefName}` : ""}
            </span>
          ) : null}
        </div>
      </Panel>
    );
  }

  const row = item.row;
  const due = dueNote(row);
  return (
    <>
      {row.request || row.summary || row.defaultPick !== null ? (
        <Panel label="The question">
          {row.request || row.summary ? <host.Markdown content={row.request || row.summary} className="text-[15px] leading-7" /> : null}
          {row.defaultPick !== null ? (
            <div className={cn(Boolean(row.request || row.summary) && "mt-3 border-t border-border pt-3")}>
              <Lead>{row.hasDefaulted ? "It went ahead with the default" : "If you don’t answer, it goes with"}</Lead>
              <p className="text-[15px] leading-7">{row.defaultPick}</p>
              {due.note !== null && !row.hasDefaulted ? <p className={cn("pt-1 text-xs", TONE_TEXT[due.tone])}>{due.note}</p> : null}
            </div>
          ) : null}
        </Panel>
      ) : null}
      {row.parentKey !== null ? (
        <p className="pt-3 text-sm text-muted-foreground">
          Blocks{" "}
          <a
            href={host.taskHref(row.parentKey)}
            translate="no"
            className="rounded-sm font-mono tabular-nums text-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {row.parentKey}
          </a>
          {row.parentTitle ? ` ${row.parentTitle}` : null}
        </p>
      ) : null}
    </>
  );
}
