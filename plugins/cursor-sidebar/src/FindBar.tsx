import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** True when a key press belongs to a text field, so "/" must type a slash there. */
function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']") !== null;
}

/**
 * Find, then whatever sits beside it (the Inbox). In the sidebar's header row
 * it fills the space between bb's own controls at their size; above the list
 * it sits on the rows' grid: its icon on their icon column, its text on their
 * text column, and the Inbox's mark on their trailing edge. While
 * Find holds a query, the list below shows the matches instead of its own
 * list. "/" focuses it from anywhere outside a text field, and Escape clears it.
 */
export function FindBar({
  placement,
  query,
  onChange,
  height,
  children,
}: {
  /** "header" fills the sidebar's header row; "list" sits on the rows' grid above the list. */
  placement: "header" | "list";
  query: string;
  onChange: (query: string) => void;
  /** The header row's control size, so Find matches bb's own buttons there. */
  height?: number;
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
    <div
      className={cn("flex items-center gap-1", placement === "list" ? "cs-row-inset pb-1 pt-1" : "cs-find--header w-full min-w-0")}
      data-find-bar={placement}
      style={height === undefined ? undefined : ({ "--cs-find-height": `${height}px` } as CSSProperties)}
    >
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
 * The Inbox toggle beside Find: its mark and the number waiting on you. Pressed,
 * the list below is the Inbox.
 */
export function InboxToggle({
  on,
  onChange,
  count,
  overdue,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  count: number;
  overdue: number;
}) {
  const label = `Inbox: ${count === 0 ? "nothing" : count} waiting on you${overdue > 0 ? `, ${overdue} overdue` : ""}`;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={on ? "Back to the list" : label}
      onClick={() => onChange(!on)}
      data-inbox-toggle=""
      className={cn(
        "cs-inbox-toggle flex h-7 shrink-0 items-center gap-1 rounded-md text-xs font-medium transition-colors duration-150 ease-out motion-reduce:transition-none max-md:h-9 pointer-coarse:h-9",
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
