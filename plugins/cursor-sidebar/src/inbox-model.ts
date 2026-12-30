/**
 * The Inbox page's model, with no React in it: its routes, what a run is
 * asking, how one item reads in the list, what a refresh reports, and the
 * dock's actions for the item on screen. The dock is the page's one place to act, so what it offers is
 * decided here, per item, and tested without rendering.
 */
import type { SweepResult, UndeliveredAnswer } from "./server";
import { WAITING_KINDS, type WaitingItem, type WaitingKind } from "./waiting";

// Routes ---------------------------------------------------------------------

/** The list (every action, or one), what was answered, or one item's page. */
export type InboxRoute = { page: "list"; kind: WaitingKind | null } | { page: "answers" } | { page: "item"; id: string };

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** `subPath` arrives percent-encoded, one segment at a time. */
export function parseInboxRoute(subPath: string): InboxRoute {
  const segments = subPath.split("/").filter((segment) => segment !== "").map(decoded);
  if (segments[0] === "item" && segments.length > 1) return { page: "item", id: segments.slice(1).join("/") };
  if (segments[0] === "answers") return { page: "answers" };
  const kind = WAITING_KINDS.find((entry) => entry === segments[0]);
  return { page: "list", kind: kind ?? null };
}

/** Unencoded segments, as `toPluginPanel` takes them. */
export function inboxRoutePath(route: InboxRoute): string {
  if (route.page === "item") return `item/${route.id}`;
  if (route.page === "answers") return "answers";
  return route.kind ?? "";
}

/** The item after this one, else the one before it: where the page goes once this one is handled. */
export function neighbourOf(items: readonly WaitingItem[], id: string): { previous: WaitingItem | null; next: WaitingItem | null } {
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) return { previous: null, next: items[0] ?? null };
  return { previous: items[index - 1] ?? null, next: items[index + 1] ?? null };
}

// What a run is asking ---------------------------------------------------------

export interface AskOption {
  label: string;
  value: string;
  description: string | null;
}

export interface AskQuestion {
  id: string;
  prompt: string;
  options: AskOption[];
  allowFreeText: boolean;
  multiSelect: boolean;
}

/**
 * A run's pending interaction, reduced to what the page shows and the dock
 * can answer. `answerable` is false for a permission grant, whose answer names
 * the permissions granted: that one is answered in the thread.
 */
export type Ask =
  | { kind: "approval"; id: string; subject: string; detail: string | null; reason: string | null; answerable: boolean }
  | { kind: "question"; id: string; questions: AskQuestion[] }
  | { kind: "other"; id: string; title: string };

export type AskResolution =
  | { decision: "allow_once"; grantedPermissions: null }
  | { decision: "deny" }
  | { kind: "user_answer"; answers: Record<string, { selected: string[]; freeText?: string }> };

type Loose = Record<string, unknown>;
const isObject = (value: unknown): value is Loose => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

function approvalSubject(subject: Loose): { subject: string; detail: string | null; answerable: boolean } {
  switch (subject.kind) {
    case "command":
      return { subject: "Run a command", detail: text(subject.command), answerable: true };
    case "file_change":
      return { subject: "Change files", detail: null, answerable: true };
    case "plan":
      return { subject: "Go ahead with the plan", detail: text(subject.plan), answerable: true };
    case "permission_grant":
      return { subject: "Grant more permissions", detail: null, answerable: false };
    case "tool_use": {
      const presentation = isObject(subject.presentation) ? subject.presentation : {};
      const label = isObject(presentation.label) ? text(presentation.label.pending) : null;
      return {
        subject: text(presentation.title) ?? label ?? `Use ${text(subject.tool) ?? "a tool"}`,
        detail: text(presentation.detail),
        answerable: true,
      };
    }
    default:
      return { subject: "Approve a step", detail: null, answerable: false };
  }
}

/** Reads one of BB's pending interactions; null when it is not pending or not understood. */
export function toAsk(interaction: unknown): Ask | null {
  if (!isObject(interaction) || interaction.status !== "pending") return null;
  const id = text(interaction.id);
  const payload = interaction.payload;
  if (id === null || !isObject(payload)) return null;
  if (payload.kind === "approval" && isObject(payload.subject)) {
    const decisions = Array.isArray(payload.availableDecisions) ? payload.availableDecisions : [];
    const described = approvalSubject(payload.subject);
    return {
      kind: "approval",
      id,
      subject: described.subject,
      detail: described.detail,
      reason: text(payload.reason),
      answerable: described.answerable && decisions.includes("allow_once") && decisions.includes("deny"),
    };
  }
  if (payload.kind === "user_question" && Array.isArray(payload.questions)) {
    const questions = payload.questions.filter(isObject).flatMap((question): AskQuestion[] => {
      const questionId = text(question.id);
      if (questionId === null) return [];
      const options = (Array.isArray(question.options) ? question.options : []).filter(isObject).flatMap((option): AskOption[] => {
        const label = text(option.label);
        const value = typeof option.value === "string" ? option.value : null;
        return label === null || value === null ? [] : [{ label, value, description: text(option.description) }];
      });
      return [
        {
          id: questionId,
          prompt: text(question.prompt) ?? "",
          options,
          allowFreeText: question.allowFreeText === true,
          multiSelect: question.multiSelect === true,
        },
      ];
    });
    return questions.length === 0 ? null : { kind: "question", id, questions };
  }
  return { kind: "other", id, title: text(payload.title) ?? "The run is waiting on you" };
}

/** The first pending interaction the page can describe. */
export function firstAsk(interactions: readonly unknown[]): Ask | null {
  for (const interaction of interactions) {
    const ask = toAsk(interaction);
    if (ask !== null) return ask;
  }
  return null;
}

/** A question the dock can answer by itself: one question, one pick, a handful of options. */
export const DOCK_OPTION_LIMIT = 4;
export function dockQuestion(ask: Ask | null): AskQuestion | null {
  if (ask === null || ask.kind !== "question" || ask.questions.length !== 1) return null;
  const question = ask.questions[0]!;
  if (question.multiSelect) return null;
  if (question.options.length > DOCK_OPTION_LIMIT) return null;
  if (question.options.length === 0 && !question.allowFreeText) return null;
  return question;
}

// The dock ---------------------------------------------------------------------

/** Phone width: the sidebar is a drawer and BB's title bar has no room for a breadcrumb. */
export const INBOX_NARROW_QUERY = "(max-width: 767px)";

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];
export const MERGE_METHOD_LABEL: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

export type DockActionId =
  | "allow"
  | "deny"
  | "pick"
  | "reply"
  | "retry-run"
  | "mark-seen"
  | "retry-delivery"
  | "let-go"
  | "approve"
  | "decline"
  | "accept-default"
  | "dismiss"
  | "answer"
  | "answered-elsewhere"
  | "merge"
  | "dismiss-merge"
  | "open-thread"
  | "open-task"
  | "open-pr";

export type DockIcon =
  | "Check"
  | "X"
  | "MessageSquare"
  | "RotateCcw"
  | "Eye"
  | "CircleCheck"
  | "GitMerge"
  | "GitPullRequest"
  | "ExternalLink"
  | "FileText";

/** A step the dock asks for before it acts: a note to write, or a merge to confirm. */
export type DockForm =
  /** `shots`: it takes screenshots, which are kept on the task. */
  | { kind: "note"; label: string; placeholder: string; submit: string; required: boolean; shots?: true }
  | { kind: "merge"; number: number; base: string | null };

export interface DockAction {
  id: DockActionId;
  /** For `pick`: the option's value. */
  value?: string;
  label: string;
  /** The tooltip and accessible description, when the label alone is not enough. */
  hint?: string;
  icon?: DockIcon;
  tone?: "danger";
  form?: DockForm;
}

/**
 * What the dock offers for one item: the action Enter takes, the other answers
 * beside it as words, and the ways out (open the thread, the task, the pull
 * request) as icons.
 */
export interface DockSpec {
  primary: DockAction | null;
  secondary: DockAction[];
  quiet: DockAction[];
}

const OPEN_THREAD: DockAction = { id: "open-thread", label: "Open the thread", icon: "ExternalLink" };
const OPEN_TASK: DockAction = { id: "open-task", label: "Open the task", icon: "FileText" };
const REPLY_FORM: Extract<DockForm, { kind: "note" }> = { kind: "note", label: "Your reply", placeholder: "Reply to the run", submit: "Send reply", required: true };
const ANSWERED_ELSEWHERE: DockAction = {
  id: "answered-elsewhere",
  label: "Already answered",
  hint: "You already answered this in a conversation: close the task without sending anything",
  icon: "CircleCheck",
};

function clipped(label: string, limit = 32): string {
  return label.length <= limit ? label : `${label.slice(0, limit - 1).trimEnd()}…`;
}

function replyDock(ask: Ask | null): DockSpec {
  if (ask !== null && ask.kind === "approval") {
    const deny: DockAction = { id: "deny", label: "Deny", icon: "X", tone: "danger" };
    if (!ask.answerable) {
      return { primary: { ...OPEN_THREAD, label: "Review in the thread", hint: "This approval names the permissions it grants, so it is answered in the thread" }, secondary: [], quiet: [] };
    }
    return {
      primary: { id: "allow", label: "Allow once", icon: "Check", hint: `${ask.subject}: allow it this one time` },
      secondary: [deny],
      quiet: [OPEN_THREAD],
    };
  }
  const question = dockQuestion(ask);
  if (question !== null) {
    const picks = question.options.map(
      (option): DockAction => ({ id: "pick", value: option.value, label: clipped(option.label), hint: option.description ?? option.label }),
    );
    const reply: DockAction | null = question.allowFreeText
      ? { id: "reply", label: picks.length > 0 ? "Something else…" : "Answer…", icon: "MessageSquare", form: { ...REPLY_FORM, label: "Your answer", placeholder: "Answer in your own words", submit: "Send answer" } }
      : null;
    // No option is the default: a pick is a decision, so Enter takes none of them.
    if (picks.length === 0) return { primary: reply, secondary: [], quiet: [OPEN_THREAD] };
    return { primary: null, secondary: reply === null ? picks : [...picks, reply], quiet: [OPEN_THREAD] };
  }
  if (ask !== null && ask.kind === "question") {
    return { primary: { ...OPEN_THREAD, label: "Answer in the thread", hint: "It asked more than one question, or one with several picks" }, secondary: [], quiet: [] };
  }
  if (ask !== null && ask.kind === "other") {
    return { primary: { ...OPEN_THREAD, label: "Answer in the thread" }, secondary: [], quiet: [] };
  }
  return { primary: { id: "reply", label: "Reply", icon: "MessageSquare", form: REPLY_FORM }, secondary: [], quiet: [OPEN_THREAD] };
}

/** The asking thread first when it is known, then its task. */
const taskWaysOut = (row: { askerThreadId: string | null }): DockAction[] =>
  row.askerThreadId === null ? [ANSWERED_ELSEWHERE, OPEN_TASK] : [ANSWERED_ELSEWHERE, OPEN_THREAD, OPEN_TASK];

/** `ask` is the run's pending interaction for a Reply item; null when there is none, or for any other kind. */
export function dockFor(item: WaitingItem, ask: Ask | null = null): DockSpec {
  switch (item.kind) {
    case "reply":
      return replyDock(ask);
    case "fix":
      if (item.source === "answer") {
        // With no asker, or an archived one, a resend finds nobody again.
        if (item.answer.outcome === "no-asker" || item.answer.outcome === "asker-gone") {
          return {
            primary: { id: "let-go", label: "Let it go", icon: "Check", hint: "Your answer stays on the task; nobody is waiting for it" },
            secondary: [],
            quiet: [OPEN_TASK],
          };
        }
        return {
          primary: { id: "retry-delivery", label: "Send it again", icon: "RotateCcw", hint: "Send your recorded answer to the asking thread again" },
          secondary: [{ id: "let-go", label: "Let it go", hint: "Leave the answer undelivered on purpose" }],
          quiet: [OPEN_TASK],
        };
      }
      return {
        primary: { id: "retry-run", label: "Retry the run", icon: "RotateCcw", hint: "Run the failed turn again" },
        secondary: [
          { id: "reply", label: "Reply…", icon: "MessageSquare", form: { ...REPLY_FORM, placeholder: "Tell the run what to do next" } },
          { id: "mark-seen", label: "Dismiss", hint: "Mark as seen and take it out of the Inbox without changing the run" },
        ],
        quiet: [OPEN_THREAD],
      };
    case "approve":
      return {
        primary: { id: "approve", label: "Approve", icon: "Check" },
        secondary: [
          {
            id: "decline",
            label: "Decline…",
            tone: "danger",
            form: { kind: "note", label: "Why you are declining (optional)", placeholder: "Why, and what would change your mind (optional)", submit: "Decline", required: false, shots: true },
          },
        ],
        quiet: taskWaysOut(item.row),
      };
    case "decide": {
      const answer: DockAction = {
        id: "answer",
        label: "Answer…",
        icon: "MessageSquare",
        form: { kind: "note", label: "Your answer", placeholder: "The pick, in your words", submit: "Send answer", required: true, shots: true },
      };
      if (item.row.hasDefaulted) {
        return {
          primary: { id: "dismiss", label: "Keep the default", icon: "Check", hint: "It already went ahead with the default: keep that and clear this" },
          secondary: [answer],
          quiet: taskWaysOut(item.row),
        };
      }
      if (item.row.defaultPick !== null) {
        return { primary: { id: "accept-default", label: "Accept default", icon: "Check" }, secondary: [answer], quiet: taskWaysOut(item.row) };
      }
      return { primary: { ...answer, label: "Answer" }, secondary: [], quiet: taskWaysOut(item.row) };
    }
    case "merge":
      return {
        primary: {
          id: "merge",
          label: `Merge #${item.request.number}`,
          icon: "GitMerge",
          form: { kind: "merge", number: item.request.number, base: item.request.baseRefName },
        },
        secondary: [{ id: "dismiss-merge", label: "Dismiss", hint: "Hide this pull request from the Inbox without merging or closing it" }],
        quiet: [{ id: "open-pr", label: "Open the pull request", icon: "GitPullRequest" }, OPEN_THREAD],
      };
  }
}

// How an item reads ------------------------------------------------------------

/** A due date is a calendar day, so it is formatted without a timezone shift. */
export function formatDay(day: string, thisYear = new Date().getFullYear()): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: year === thisYear ? undefined : "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, date)));
}

export const UNDELIVERED_REASON: Record<UndeliveredAnswer["outcome"], (threadId: string | null) => string> = {
  "no-asker": () => "Your answer is recorded, but the task names no asking thread, so nobody was told.",
  "asker-gone": (threadId) => `Your answer is recorded, but the asking thread${threadId ? ` ${threadId}` : ""} is archived.`,
  failed: (threadId) =>
    `Your answer is recorded, but sending it to ${threadId ?? "the asking thread"} hit an error. It may still have arrived; sending again can deliver it twice.`,
  "not-sent": () => "Your answer is recorded, but Opsdesk could not confirm the task just before sending, so nothing was sent.",
  interrupted: () => "Your answer is recorded, but sending it was cut off. The thread may already have it; sending again can deliver it twice.",
};

export type Tone = "neutral" | "warning" | "danger" | "good";

export interface ItemLine {
  /** The run, task or pull request, in a few words. */
  title: string;
  /** One line under or beside the title: what it is waiting for. */
  preview: string;
  /** Where it comes from: a task key or a pull request number; null for a plain run. */
  reference: string | null;
  /** The state worth a glance: a due date, "Not delivered", "Failed". */
  note: string | null;
  noteTone: Tone;
  /** When it started waiting (epoch ms); null when the item carries a due date instead. */
  since: number | null;
}

export function dueNote(row: { dueDate: string | null; isOverdue: boolean; hasDefaulted: boolean }): { note: string | null; tone: Tone } {
  if (row.dueDate === null) return row.hasDefaulted ? { note: "Went ahead with the default", tone: "warning" } : { note: null, tone: "neutral" };
  const day = formatDay(row.dueDate);
  if (row.hasDefaulted) return { note: `Defaulted ${day}`, tone: "warning" };
  if (row.isOverdue) return { note: `Overdue since ${day}`, tone: "danger" };
  return { note: `Due ${day}`, tone: "neutral" };
}

export function itemLine(item: WaitingItem): ItemLine {
  switch (item.kind) {
    case "reply":
      return {
        title: item.thread.displayTitle,
        preview: item.thread.hasPendingInteraction ? "Stopped to ask you something" : "Finished its turn with a question for you",
        reference: null,
        note: null,
        noteTone: "neutral",
        since: item.thread.latestAttentionAt || item.thread.updatedAt,
      };
    case "fix":
      if (item.source === "answer") {
        return {
          title: item.answer.title,
          preview: UNDELIVERED_REASON[item.answer.outcome](item.answer.threadId),
          reference: item.answer.key,
          note: "Not delivered",
          noteTone: "warning",
          since: null,
        };
      }
      return {
        title: item.thread.displayTitle,
        preview: "Failed while you were away, and nobody has looked",
        reference: null,
        note: "Failed",
        noteTone: "danger",
        since: item.thread.latestAttentionAt || item.thread.updatedAt,
      };
    case "approve":
    case "decide": {
      const due = dueNote(item.row);
      const fallback = item.kind === "approve" ? "Waits on your yes" : "Waits on your pick";
      return {
        title: item.row.title,
        preview: item.row.defaultPick !== null ? `Default: ${item.row.defaultPick}` : item.row.summary || fallback,
        reference: item.row.key,
        note: due.note,
        noteTone: due.tone,
        since: null,
      };
    }
    case "merge":
      return {
        title: item.request.title,
        preview: [item.request.checks, item.request.review].filter((part) => part !== null).join(" · "),
        reference: `#${item.request.number}`,
        note: "Ready to merge",
        noteTone: "good",
        since: item.request.updatedAt,
      };
  }
}

/** "12m", "3h", "2d": how long ago, for a list column. */
export function agoLabel(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

// Refresh ----------------------------------------------------------------------

export interface InboxNotice {
  tone: "success" | "warning";
  title: string;
  description?: string;
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** How many names a notice spells out before it counts the rest. */
const NAMED_LIMIT = 4;
function named(names: readonly string[]): string {
  if (names.length <= NAMED_LIMIT) return listed(names);
  return `${names.slice(0, NAMED_LIMIT).join(", ")} and ${names.length - NAMED_LIMIT} more`;
}

/**
 * What a refresh says about the decisions it closed because a thread had
 * already recorded the answer, and about any it could not check. A refresh that
 * closed nothing says nothing.
 */
export function sweepNotices(result: SweepResult): InboxNotice[] {
  const notices: InboxNotice[] = [];
  const keys = result.cleared.map((cleared) => cleared.key);
  if (keys.length > 0) {
    const one = keys.length === 1;
    // An asker that is the recording thread, or that was never named, has nothing to be told.
    const untold = result.cleared.filter((cleared) => cleared.asker === "failed" || cleared.asker === "gone").map((cleared) => cleared.key);
    const answered = one ? "You already answered it in a thread." : `${named(keys)}. You already answered them in a thread.`;
    const asker =
      untold.length === 0
        ? ""
        : untold.length === 1
          ? ` The thread that asked ${untold[0]} was not told.`
          : ` The threads that asked ${named(untold)} were not told.`;
    notices.push({
      tone: untold.length === 0 ? "success" : "warning",
      title: one ? `Cleared ${keys[0]}` : `Cleared ${keys.length} decisions`,
      description: answered + asker,
    });
  }
  if (result.failed.length > 0) {
    const [first, ...rest] = result.failed;
    notices.push({
      tone: "warning",
      title: "Couldn’t check for answered decisions",
      description: `${first!.name}: ${first!.reason}${rest.length === 0 ? "" : ` (and ${rest.length} more)`}`,
    });
  }
  return notices;
}
