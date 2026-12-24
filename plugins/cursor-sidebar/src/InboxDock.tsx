/**
 * The Inbox item page's dock: one pill at the foot of the page holding every
 * way to act on the item above it. What it holds comes from `dockFor`; this
 * file draws it, opens a form in place when an action needs a note or a
 * second look (a merge), and reports what was pressed.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { DockShots } from "./DockShots";
import { MERGE_METHOD_LABEL, MERGE_METHODS, type DockAction, type DockSpec, type MergeMethod } from "./inbox-model";
import { addShots, NOTE_LIMIT_WITH_SHOTS } from "./task-screenshots";

/** What a press carries: the note written and its screenshots, or the merge method picked. */
export interface DockPress {
  note: string;
  shots: readonly File[];
  method: MergeMethod;
}

const METHOD_KEY = "bb-plugin-cursor-sidebar:inbox-merge-method:v1";

function rememberedMethod(): MergeMethod {
  try {
    const stored = window.localStorage.getItem(METHOD_KEY);
    return MERGE_METHODS.find((method) => method === stored) ?? "squash";
  } catch {
    return "squash";
  }
}

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const PILL_BUTTON = cn(
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50 max-md:h-11 max-md:px-2.5",
  FOCUS,
);
const PRIMARY = cn(PILL_BUTTON, "bg-primary text-primary-foreground hover:bg-primary/90 max-md:min-w-0 max-md:flex-1 max-md:justify-center");
/** On a phone, three or more choices stack one per row, each as wide as the dock. */
const STACKED = "max-md:min-w-0 max-md:basis-full max-md:shrink max-md:justify-start";
/** The choice that opens a form ("Something else…") shares the last row with the icon buttons. */
const STACKED_LAST = "max-md:min-w-0 max-md:flex-1 max-md:justify-start";
const SECONDARY = cn(PILL_BUTTON, "text-foreground hover:bg-state-hover");
const DANGER = cn(PILL_BUTTON, "text-destructive hover:bg-destructive/10");
const ICON_BUTTON = cn(
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 ease-out hover:bg-state-hover hover:text-foreground motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 max-md:h-11 max-md:w-10",
  FOCUS,
);

export function InboxDock({
  spec,
  busy,
  error,
  note,
  hrefOf,
  onPress,
  formOpen,
  onFormOpenChange,
}: {
  spec: DockSpec;
  /** An action is on its way: nothing else can be pressed. */
  busy: boolean;
  error: string | null;
  /** A line under the pill while the dock cannot act yet ("Reading what it asked…"). */
  note: string | null;
  /** An action that is a plain link (the task, the pull request) gets its address here. */
  hrefOf: (action: DockAction) => string | null;
  onPress: (action: DockAction, press: DockPress) => void;
  /** The action whose form is open; the page owns it so Enter and Escape know. */
  formOpen: DockAction | null;
  onFormOpenChange: (action: DockAction | null) => void;
}) {
  const press = (action: DockAction) => {
    if (action.form !== undefined) onFormOpenChange(action);
    else onPress(action, { note: "", shots: [], method: "squash" });
  };

  const stacked = spec.primary === null && spec.secondary.length >= 3;

  return (
    <div
      className="cs-inbox-dock pointer-events-none flex shrink-0 flex-col items-center gap-1.5 px-4 pb-4 pt-3 max-md:px-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))] max-md:pt-2"
      data-inbox-dock=""
    >
      {error !== null ? (
        <p role="alert" className="pointer-events-auto max-w-xl rounded-lg border border-destructive/40 bg-background px-3 py-1.5 text-center text-xs text-destructive shadow-sm">
          {error}
        </p>
      ) : null}
      {formOpen !== null && formOpen.form !== undefined ? (
        <DockFormCard
          key={formOpen.id}
          action={formOpen}
          busy={busy}
          onCancel={() => onFormOpenChange(null)}
          onSubmit={(pressed) => onPress(formOpen, pressed)}
        />
      ) : (
        <div
          role="toolbar"
          aria-label="What you can do with this"
          data-dock-stacked={stacked ? "" : undefined}
          className={cn(
            "cs-inbox-dock-pill pointer-events-auto inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[26px] border border-border bg-popover p-1.5 text-popover-foreground shadow-lg max-md:flex max-md:w-full",
            stacked && "max-md:justify-end max-md:gap-0.5",
          )}
        >
          {spec.primary !== null ? (
            <DockButton action={spec.primary} className={PRIMARY} busy={busy} hrefOf={hrefOf} onPress={press} primary />
          ) : null}
          {spec.secondary.map((action) => (
            <DockButton
              key={`${action.id}:${action.value ?? ""}`}
              action={action}
              className={cn(action.tone === "danger" ? DANGER : SECONDARY, stacked && (action.form === undefined ? STACKED : STACKED_LAST))}
              busy={busy}
              hrefOf={hrefOf}
              onPress={press}
            />
          ))}
          {spec.quiet.length > 0 && (spec.primary !== null || spec.secondary.length > 0) ? (
            <span aria-hidden="true" className={cn("mx-1 h-5 w-px shrink-0 bg-border max-md:hidden")} />
          ) : null}
          {spec.quiet.map((action) => (
            <DockButton key={action.id} action={action} className={ICON_BUTTON} busy={busy} hrefOf={hrefOf} onPress={press} iconOnly />
          ))}
        </div>
      )}
      {note !== null && formOpen === null ? (
        <p role="status" className="pointer-events-auto text-xs text-muted-foreground">
          {note}
        </p>
      ) : null}
    </div>
  );
}

function DockButton({
  action,
  className,
  busy,
  hrefOf,
  onPress,
  primary = false,
  iconOnly = false,
}: {
  action: DockAction;
  className: string;
  busy: boolean;
  hrefOf: (action: DockAction) => string | null;
  onPress: (action: DockAction) => void;
  primary?: boolean;
  iconOnly?: boolean;
}) {
  const title = action.hint ?? (iconOnly ? action.label : undefined);
  const body = (
    <>
      {action.icon !== undefined && (iconOnly || primary) ? <Icon name={action.icon} aria-hidden="true" className="size-4 shrink-0" /> : null}
      {iconOnly ? <span className="sr-only">{action.label}</span> : <span className="truncate">{action.label}</span>}
      {primary && action.form === undefined ? (
        <kbd aria-hidden="true" className="ml-0.5 flex h-5 items-center rounded-full bg-primary-foreground/15 px-1.5 font-sans text-[11px] leading-none max-md:hidden pointer-coarse:hidden">
          ↵
        </kbd>
      ) : null}
    </>
  );
  const href = hrefOf(action);
  if (href !== null) {
    const external = /^https?:/.test(href);
    return (
      <a
        href={href}
        // An app route takes no target: with one, BB reloads the window and its back arrow has nowhere to go.
        target={external ? "_blank" : undefined}
        rel={external ? "noreferrer" : undefined}
        title={title}
        data-dock-action={action.id}
        className={className}
      >
        {body}
      </a>
    );
  }
  return (
    <button
      type="button"
      title={title}
      disabled={busy}
      data-dock-action={action.id}
      data-dock-primary={primary ? "" : undefined}
      aria-keyshortcuts={primary && action.form === undefined ? "Enter" : undefined}
      aria-haspopup={action.form !== undefined ? "dialog" : undefined}
      className={className}
      onClick={() => onPress(action)}
    >
      {body}
    </button>
  );
}

/** The dock, opened into a form: a note to write, or a merge to confirm. */
function DockFormCard({
  action,
  busy,
  onCancel,
  onSubmit,
}: {
  action: DockAction;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (press: DockPress) => void;
}) {
  const form = action.form!;
  const [note, setNote] = useState("");
  const [method, setMethod] = useState<MergeMethod>(rememberedMethod);
  const [shots, setShots] = useState<File[]>([]);
  const [shotProblem, setShotProblem] = useState<string | null>(null);
  const takesShots = form.kind === "note" && form.shots === true;
  const fieldId = useId();
  const first = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  // The form opened because you asked for it, so it takes the keyboard.
  useEffect(() => {
    first.current?.focus();
  }, []);

  const blocked = busy || (form.kind === "note" && form.required && note.trim() === "" && shots.length === 0);
  const attach = (files: readonly File[]) => {
    const next = addShots(shots, files);
    setShots(next.shots);
    setShotProblem(next.problem);
  };
  const submit = () => {
    if (blocked) return;
    if (form.kind === "merge") {
      try {
        window.localStorage.setItem(METHOD_KEY, method);
      } catch {
        // Best effort: the method still applies to this merge.
      }
    }
    onSubmit({ note: note.trim(), shots, method });
  };

  return (
    <form
      aria-label={action.label.replace(/…$/, "")}
      data-dock-form={action.id}
      className="cs-inbox-dock-form pointer-events-auto w-full max-w-xl rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-lg"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onPaste={(event) => {
        // Copied cells and pages carry a picture of themselves beside their text; there the text is what was meant.
        if (!takesShots || busy || event.clipboardData.files.length === 0 || event.clipboardData.types.includes("text/plain")) return;
        event.preventDefault();
        attach([...event.clipboardData.files]);
      }}
      onDragOver={(event) => {
        if (takesShots && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!takesShots || event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        if (!busy) attach([...event.dataTransfer.files]);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          submit();
        }
      }}
    >
      {form.kind === "note" ? (
        <>
          <label htmlFor={fieldId} className="block px-1 pb-1.5 text-xs font-medium text-muted-foreground">
            {form.label}
          </label>
          <textarea
            id={fieldId}
            ref={(element) => {
              first.current = element;
            }}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={takesShots ? NOTE_LIMIT_WITH_SHOTS : 4000}
            disabled={busy}
            placeholder={form.placeholder}
            className={cn(
              "block max-h-48 min-h-[72px] w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-foreground placeholder:text-muted-foreground",
              FOCUS,
            )}
          />
          {takesShots ? (
            <DockShots
              shots={shots}
              problem={shotProblem}
              busy={busy}
              onAdd={attach}
              onRemove={(file) => {
                setShots(shots.filter((held) => held !== file));
                setShotProblem(null);
              }}
            />
          ) : null}
        </>
      ) : (
        <fieldset disabled={busy} className="px-1">
          <legend className="pb-2 text-sm font-medium text-foreground">
            Merge #{form.number}
            {form.base !== null ? (
              <>
                {" into "}
                <span className="font-mono text-[13px]" translate="no">
                  {form.base}
                </span>
              </>
            ) : null}
          </legend>
          <div className="flex flex-col gap-0.5">
            {MERGE_METHODS.map((entry, index) => (
              <label
                key={entry}
                className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm text-foreground hover:bg-state-hover has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring max-md:min-h-11"
              >
                <input
                  ref={
                    index === 0
                      ? (element) => {
                          first.current = element;
                        }
                      : undefined
                  }
                  type="radio"
                  name={`${fieldId}-method`}
                  value={entry}
                  checked={method === entry}
                  onChange={() => setMethod(entry)}
                  className="size-3.5 accent-[var(--primary)] outline-none"
                />
                {MERGE_METHOD_LABEL[entry]}
              </label>
            ))}
          </div>
          <p className="px-2 pt-2 text-xs text-muted-foreground">A merge cannot be undone from here.</p>
        </fieldset>
      )}
      <div className="flex items-center justify-end gap-1.5 pt-3">
        <span className="mr-auto px-1 text-[11px] text-muted-foreground max-md:hidden pointer-coarse:hidden">Esc to cancel · ⌘↵ to send</span>
        <button type="button" className={SECONDARY} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className={cn(PRIMARY, action.tone === "danger" && "bg-destructive text-white hover:bg-destructive/90")} disabled={blocked}>
          {busy ? "Working…" : form.kind === "merge" ? MERGE_METHOD_LABEL[method] : form.submit}
        </button>
      </div>
    </form>
  );
}
