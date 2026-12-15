/**
 * The Inbox's cards for Opsdesk's tasks: a decision or approval you answer in
 * place, and an answer that never reached the thread that asked. Answering
 * goes through Opsdesk, which comments the answer and closes the task so the
 * waiting thread wakes to it.
 */
import { useId, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { DecisionAnswer, DecisionRow, UndeliveredAnswer } from "./server";

/** "12:04", the clock time of the last read that worked. */
export function checkedLabel(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const BUTTON =
  "rounded-md px-2 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring disabled:pointer-events-none disabled:opacity-50 max-md:min-h-9 pointer-coarse:min-h-9";
const PRIMARY = cn(BUTTON, "bg-primary text-primary-foreground hover:bg-primary/90");
const SECONDARY = cn(BUTTON, "border border-sidebar-border text-sidebar-foreground/90 hover:bg-sidebar-accent/60");
const QUIET = cn(BUTTON, "text-sidebar-foreground/73 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90");

export function DecisionCard({
  row,
  onAnswer,
  onAnsweredElsewhere,
  onNavigate,
}: {
  row: DecisionRow;
  onAnswer: (answer: DecisionAnswer) => Promise<void>;
  /** Close it as answered in a conversation; the note, if any, says what was decided. */
  onAnsweredElsewhere: (note: string) => Promise<void>;
  onNavigate: () => void;
}) {
  const [open, setOpen] = useState(false);
  // "answer" writes a different pick; "decline" refuses an approval;
  // "elsewhere" closes one already answered in a conversation.
  const [draft, setDraft] = useState<"answer" | "decline" | "elsewhere" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();
  const approval = row.kind === "approval";

  const send = async (answer: DecisionAnswer | { kind: "elsewhere"; note: string }) => {
    setBusy(true);
    setError(null);
    try {
      if (answer.kind === "elsewhere") await onAnsweredElsewhere(answer.note);
      else await onAnswer(answer);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="cs-decision mx-1.5 rounded-md border border-sidebar-border px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs leading-4 text-sidebar-foreground/73">
        <TaskLink taskKey={row.key} onNavigate={onNavigate} />
        <span>{approval ? "Approval" : "Decision"}</span>
        <DueLabel row={row} />
      </div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="mt-1 block w-full rounded text-left text-sm leading-5 text-sidebar-foreground/95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring"
      >
        <span className={cn("block", !open && "line-clamp-3")}>{row.title}</span>
      </button>
      {open && row.summary ? <p className="mt-1 text-xs leading-4 text-sidebar-foreground/73">{row.summary}</p> : null}
      {open && row.parentKey !== null ? (
        <p className="mt-1 text-2xs leading-4 text-sidebar-foreground/73">
          Blocks <TaskLink taskKey={row.parentKey} onNavigate={onNavigate} />
          {row.parentTitle ? ` ${row.parentTitle}` : null}
        </p>
      ) : null}
      {row.defaultPick !== null ? (
        <p className={cn("mt-1 text-xs leading-4 text-sidebar-foreground/90", !open && "line-clamp-2")}>
          <span className="text-sidebar-foreground/60">Default: </span>
          {row.defaultPick}
        </p>
      ) : null}
      {draft === null ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {approval ? (
            <>
              <button type="button" className={PRIMARY} disabled={busy} onClick={() => void send({ kind: "approve", note: "" })}>
                {busy ? "Saving…" : "Approve"}
              </button>
              <button type="button" className={SECONDARY} disabled={busy} onClick={() => setDraft("decline")}>
                Decline…
              </button>
            </>
          ) : (
            <>
              {row.hasDefaulted ? (
                // It already went ahead with the default; dismissing keeps that and clears the card.
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={busy}
                  title="Keep the default it went ahead with, and clear this"
                  onClick={() => void send({ kind: "dismiss" })}
                >
                  {busy ? "Saving…" : "Dismiss"}
                </button>
              ) : row.defaultPick !== null ? (
                <button type="button" className={PRIMARY} disabled={busy} onClick={() => void send({ kind: "accept-default" })}>
                  {busy ? "Saving…" : "Accept default"}
                </button>
              ) : null}
              <button type="button" className={SECONDARY} disabled={busy} onClick={() => setDraft("answer")}>
                Answer…
              </button>
            </>
          )}
          {/* Answered in a conversation, or before any thread could record it: close the record. */}
          <button
            type="button"
            className={QUIET}
            disabled={busy}
            title="You already answered this in a conversation: close the task without sending anything"
            onClick={() => setDraft("elsewhere")}
          >
            Already answered…
          </button>
        </div>
      ) : (
        <form
          className="mt-2"
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft === "elsewhere" ? { kind: "elsewhere", note } : { kind: draft, note });
          }}
        >
          <label htmlFor={noteId} className="sr-only">
            {draft === "decline"
              ? "Why you are declining (optional)"
              : draft === "elsewhere"
                ? "What you decided (optional)"
                : "Your answer"}
          </label>
          <textarea
            id={noteId}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={4000}
            // The field opened because you asked for it.
            autoFocus
            disabled={busy}
            placeholder={
              draft === "decline"
                ? "Why, and what would change your mind (optional)"
                : draft === "elsewhere"
                  ? "What you decided, for the record (optional)"
                  : "The pick, in your words"
            }
            className="block w-full resize-y rounded-md border border-sidebar-border bg-transparent px-2 py-1.5 text-xs leading-4 text-sidebar-foreground placeholder:text-sidebar-foreground/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring"
          />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <button type="submit" className={PRIMARY} disabled={busy || (draft === "answer" && note.trim().length === 0)}>
              {busy ? "Saving…" : draft === "decline" ? "Decline" : draft === "elsewhere" ? "Close as answered" : "Send answer"}
            </button>
            <button
              type="button"
              className={SECONDARY}
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setNote("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error !== null ? (
        <p role="alert" className="mt-1.5 text-2xs leading-4 text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

const UNDELIVERED_REASON: Record<UndeliveredAnswer["outcome"], (threadId: string | null) => string> = {
  "no-asker": () => "Your answer is recorded, but the task names no asking thread, so nobody was told.",
  "asker-gone": (threadId) => `Your answer is recorded, but the asking thread${threadId ? ` ${threadId}` : ""} is archived.`,
  failed: (threadId) =>
    `Your answer is recorded, but sending it to ${threadId ?? "the asking thread"} hit an error. It may still have arrived; retrying can send it twice.`,
  "not-sent": () => "Your answer is recorded, but Opsdesk could not confirm the task just before sending, so nothing was sent.",
  interrupted: () => "Your answer is recorded, but sending it was cut off. The thread may already have it; retrying can send it twice.",
};

/** An answered task whose asking thread was not told: retry the send, or let it go. */
export function UndeliveredCard({
  item,
  onNavigate,
  onRetry,
  onLetGo,
}: {
  item: UndeliveredAnswer;
  onNavigate: () => void;
  onRetry: () => Promise<void>;
  onLetGo: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="cs-decision cs-undelivered mx-1.5 rounded-md border border-sidebar-border px-2.5 py-2" data-undelivered={item.outcome}>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs leading-4 text-sidebar-foreground/73">
        <TaskLink taskKey={item.key} onNavigate={onNavigate} />
        <span className="font-medium text-[var(--warning-text)]">Not delivered</span>
      </div>
      <p className="mt-0.5 text-xs font-medium leading-snug text-sidebar-foreground/90">{item.title}</p>
      <p role="status" title={item.detail ?? undefined} className="mt-1 text-2xs leading-4 text-sidebar-foreground/73">
        {UNDELIVERED_REASON[item.outcome](item.threadId)}
      </p>
      {item.answer.length > 0 ? (
        <p className="mt-1 line-clamp-2 text-2xs leading-4 text-sidebar-foreground/60">{item.answer.replace(/\*\*/g, "")}</p>
      ) : null}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button type="button" className={PRIMARY} disabled={busy} onClick={() => void run(onRetry)}>
          {busy ? "Sending…" : "Retry"}
        </button>
        <button type="button" className={SECONDARY} disabled={busy} onClick={() => void run(onLetGo)}>
          Let go
        </button>
      </div>
      {error !== null ? (
        <p role="alert" className="mt-1 text-2xs text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** Opens the task in BB Tasks, the same route Opsdesk links to. */
export function TaskLink({ taskKey, onNavigate }: { taskKey: string; onNavigate: () => void }) {
  return (
    <a
      href={`/plugins/tasks/tasks/task/${encodeURIComponent(taskKey)}`}
      onClick={onNavigate}
      title={`Open ${taskKey} in Tasks`}
      translate="no"
      className="rounded-sm font-mono tabular-nums underline decoration-dotted decoration-sidebar-foreground/40 underline-offset-2 hover:text-sidebar-foreground/95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring"
    >
      {taskKey}
    </a>
  );
}

function DueLabel({ row }: { row: DecisionRow }) {
  if (row.dueDate === null) return null;
  const day = formatDay(row.dueDate);
  if (row.hasDefaulted) return <span className="text-destructive">Defaulted {day}</span>;
  if (row.isOverdue) return <span className="text-destructive">Overdue since {day}</span>;
  return <span>Due {day}</span>;
}

export function Empty({ title, detail, icon = "Inbox" }: { title: string; detail: ReactNode; icon?: "Inbox" | "CircleCheck" | "Search" }) {
  return (
    <div className="mx-1.5 mt-2 flex flex-col items-center rounded-lg border border-dashed border-sidebar-border px-4 py-6 text-center">
      <span className="mb-2 flex size-8 items-center justify-center rounded-md bg-sidebar-accent/60 text-sidebar-foreground/73">
        <Icon name={icon} className="size-4" />
      </span>
      <p className="text-xs font-medium text-sidebar-foreground/95">{title}</p>
      <p className="mt-1 text-2xs leading-4 text-sidebar-foreground/73">{detail}</p>
    </div>
  );
}

/** A due date is a calendar day, so it is formatted without a timezone shift. */
function formatDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: year === new Date().getFullYear() ? undefined : "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, date)));
}
