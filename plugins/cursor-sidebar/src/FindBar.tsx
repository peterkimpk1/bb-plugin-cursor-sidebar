import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { MachineGlyph } from "./MachineGlyph";
import type { MachineTally } from "./machine";

/** True when a key press belongs to a text field, so "/" must type a slash there. */
function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']") !== null;
}

/**
 * Find, then whatever sits beside it (the Inbox button). It sits on the rows' grid,
 * above the list or in a header row bb gives over whole: its icon on their icon
 * column, its text on their text column, and the Inbox's mark on their
 * trailing edge. While Find holds a query, the list below shows the matches
 * instead of its own list. "/" focuses it from anywhere outside a text field,
 * and Escape clears it.
 */
export function FindBar({
  query,
  onChange,
  children,
}: {
  query: string;
  onChange: (query: string) => void;
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (typingIn(event.target) || document.querySelector("[role=dialog], [role=menu]") !== null) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="cs-row-inset flex items-center gap-1 pb-1 pt-1" data-find-bar="">
      <div className="relative min-w-0 flex-1">
        <Icon
          name="Search"
          aria-hidden="true"
          className="cs-find-icon pointer-events-none absolute top-1/2 -translate-y-1/2 text-[color:var(--bbs-text-secondary)]"
        />
        <input
          ref={input}
          type="search"
          value={query}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              if (query !== "") onChange("");
              else input.current?.blur();
            }
          }}
          aria-label="Find a thread or task"
          aria-keyshortcuts="/"
          placeholder="Find a thread or task"
          spellCheck={false}
          autoComplete="off"
          className={cn(
            "cs-find-input block h-7 w-full min-w-0 rounded-md border border-sidebar-border bg-transparent text-sm text-sidebar-foreground",
            "placeholder:text-[color:var(--bbs-text-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
            "[&::-webkit-search-cancel-button]:hidden max-md:h-9 pointer-coarse:h-9",
            "pr-7",
          )}
        />
        {query !== "" ? (
          <button
            type="button"
            aria-label="Clear search"
            title="Clear search"
            onClick={() => {
              onChange("");
              input.current?.focus();
            }}
            className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-[color:var(--bbs-text-secondary)] hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring"
          >
            <Icon name="X" aria-hidden="true" className="size-3.5" />
          </button>
        ) : (
          <kbd
            aria-hidden="true"
            className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-sans text-2xs text-[color:var(--bbs-text-secondary)] max-md:hidden pointer-coarse:hidden"
          >
            /
          </kbd>
        )}
      </div>
      {children}
    </div>
  );
}

/**
 * The Inbox button: its mark and the number waiting on you. It opens the
 * Inbox page in the main window, and reads as pressed while that page is
 * open. It sits beside Find, or in the header row beside bb's back/forward at
 * bb's control size (`height`).
 */
export function InboxToggle({
  on,
  onOpen,
  count,
  overdue,
  height,
}: {
  on: boolean;
  onOpen: () => void;
  count: number;
  overdue: number;
  height?: number;
}) {
  const label = `Inbox: ${count === 0 ? "nothing" : count} waiting on you${overdue > 0 ? `, ${overdue} overdue` : ""}`;
  return (
    <button
      type="button"
      aria-current={on ? "page" : undefined}
      aria-pressed={on}
      aria-label={label}
      title={on ? label : `Open the Inbox. ${label}`}
      onClick={onOpen}
      data-inbox-toggle=""
      style={height === undefined ? undefined : { height }}
      className={cn(
        height === undefined ? "cs-inbox-toggle" : "cs-inbox-toggle--header",
        "flex h-7 shrink-0 items-center gap-1 rounded-md text-xs font-medium transition-colors duration-150 ease-out motion-reduce:transition-none max-md:h-9 pointer-coarse:h-9",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
        on
          ? "bg-sidebar-accent text-sidebar-foreground"
          : "text-[color:var(--bbs-text-secondary)] hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90",
      )}
    >
      <Icon name="Inbox" aria-hidden="true" className="cs-nav-icon" />
      {count > 0 ? (
        <span aria-hidden="true" className={cn("cs-needs-you-count", overdue > 0 && "cs-failed-count")}>
          {count}
        </span>
      ) : null}
    </button>
  );
}

/**
 * One toggle per machine the list's threads run on, beside the Inbox: the Mac
 * mini and laptop as glyphs, the cloud as a cloud, any other host by its
 * initial, each with how many threads are working there. Pressing one fades
 * the other machines' rows; pressing it again shows every machine. Drawn only
 * when the threads run on more than one machine.
 */
export function MachineToggles({
  machines,
  focus,
  onFocus,
  height,
}: {
  machines: readonly MachineTally[];
  focus: string | null;
  onFocus: (key: string | null) => void;
  /** bb's control size, in the browser's header row. */
  height?: number;
}) {
  if (machines.length < 2) return null;
  return (
    <div role="group" aria-label="Machines" data-machine-toggles="" className="flex shrink-0 items-center gap-0.5">
      {machines.map((machine) => {
        const pressed = focus === machine.key;
        const working = machine.working === 0 ? "nothing working" : `${machine.working} working`;
        const label = `${machine.name}: ${working}. ${pressed ? "Show every machine" : "Fade the other machines"}`;
        return (
          <button
            key={machine.key}
            type="button"
            aria-pressed={pressed}
            aria-label={label}
            title={label}
            data-machine-toggle={machine.key}
            onClick={() => onFocus(pressed ? null : machine.key)}
            style={height === undefined ? undefined : { height }}
            className={cn(
              "cs-machine-toggle flex h-7 shrink-0 items-center gap-1 rounded-md text-xs font-medium tabular-nums transition-colors duration-150 ease-out motion-reduce:transition-none max-md:h-9 pointer-coarse:h-9",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
              pressed
                ? "bg-sidebar-accent text-sidebar-foreground"
                : "text-[color:var(--bbs-text-secondary)] hover:bg-sidebar-accent/60 hover:text-sidebar-foreground/90",
            )}
          >
            {machine.kind === "mini" || machine.kind === "laptop" ? (
              <MachineGlyph kind={machine.kind} className="cs-nav-icon" />
            ) : machine.kind === "cloud" ? (
              <Icon name="Cloud" aria-hidden="true" className="cs-nav-icon" />
            ) : (
              <span aria-hidden="true">{machine.name.slice(0, 1).toUpperCase()}</span>
            )}
            {machine.working > 0 ? <span aria-hidden="true">{machine.working}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
