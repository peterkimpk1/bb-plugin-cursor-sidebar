import {
  experimental_Icon as Icon,
  experimental_SidebarNavigationIcon as SidebarNavigationIcon,
  experimental_useSidebarNavigation as useSidebarNavigation,
  type ExperimentalSidebarFooterDisclosureProps,
  type ExperimentalSidebarHeaderProps,
} from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { FindBar, InboxToggle, MachineToggles } from "./FindBar";
import {
  focusedMachine,
  setFindQuery,
  setMachineFocus,
  useFindChrome,
  useFindChromeMount,
} from "./find-chrome";
import { useOpenInbox } from "./inbox-open";
import { NavigationNotice } from "./NavigationNotice";

const MENU_ITEM =
  "flex min-h-7 w-full cursor-pointer select-none items-center gap-2 rounded px-2 py-1 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:pointer-events-none disabled:opacity-50";

/** Compact draws no navigation rows; its destinations sit in the Plugins footer menu. */
export function CompactNavigation() {
  return <NavigationNotice layout="Compact" />;
}

const SEARCH_BUTTON_CLASS =
  "inline-flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

/**
 * True when bb gives this header the whole row: on the desktop app bb draws
 * its sidebar toggle and back/forward in the window's title bar and puts the
 * header slot straight into the row, with no inset. In the browser the slot
 * sits in a wrapper inset past the sidebar toggle, beside back/forward.
 */
function useOwnsHeaderRow(root: RefObject<HTMLElement | null>): boolean {
  const [owns, setOwns] = useState(false);
  useLayoutEffect(() => {
    const slot = root.current?.closest("[data-sidebar-header-slot]");
    setOwns(slot?.parentElement?.matches('[data-testid="app-sidebar-top-reserve-row"]') ?? false);
  }, [root]);
  return owns;
}

/**
 * The header row. When bb gives it the whole row (the desktop app), it holds
 * Find, the machine toggles and the Inbox toggle on the rows' grid, the same
 * as above the list, so the row is not left empty. In the browser bb insets
 * the row past its sidebar toggle, where Find could not share the rows'
 * columns, so the row holds the machine and Inbox toggles at bb's control size
 * beside back/forward and Find stays above the list. With another plugin's thread list nothing here could answer Find
 * or the Inbox, so the row holds bb's own Search threads button instead.
 */
export function CompactNavigationHeader({ controlSize }: ExperimentalSidebarHeaderProps) {
  const root = useRef<HTMLDivElement>(null);
  const ownsRow = useOwnsHeaderRow(root);
  const chrome = useFindChrome();
  useFindChromeMount("headers");
  useFindChromeMount("findHeaders", ownsRow && chrome.lists > 0);
  const state = useSidebarNavigation();
  const openInbox = useOpenInbox();
  if (chrome.lists === 0) {
    const search = state.items.find((item) => item.action.kind === "search-threads");
    if (search === undefined) return <div ref={root} className="flex w-full min-w-0 items-center" />;
    return (
      <div ref={root} className="flex w-full min-w-0 items-center">
        <button
          type="button"
          aria-label={search.label}
          title={search.label}
          aria-keyshortcuts={search.shortcut?.ariaKeyShortcuts}
          disabled={search.isDisabled}
          className={SEARCH_BUTTON_CLASS}
          style={{ width: controlSize, height: controlSize }}
          onClick={() => state.actions.activate(search.id, { target: "current" })}
        >
          <Icon name="Search" className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  }
  const height = ownsRow ? undefined : controlSize;
  const inbox = (
    <>
      <MachineToggles machines={chrome.machines} focus={focusedMachine(chrome)} onFocus={setMachineFocus} height={height} />
      <InboxToggle
        on={chrome.inboxPanels > 0}
        onOpen={openInbox}
        count={chrome.waiting}
        overdue={chrome.overdue}
        height={height}
      />
    </>
  );
  return (
    <div ref={root} className={cn("w-full min-w-0", !ownsRow && "flex items-center justify-end gap-0.5")}>
      {ownsRow ? (
        <FindBar query={chrome.query} onChange={setFindQuery}>
          {inbox}
        </FindBar>
      ) : (
        inbox
      )}
    </div>
  );
}

/**
 * The footer "Plugins" disclosure: every navigation destination but New
 * thread, Search included, plus Back to threads and Customize.
 */
export function CompactNavigationFooter({
  dismiss,
}: ExperimentalSidebarFooterDisclosureProps) {
  const state = useSidebarNavigation();

  const menuItems = state.items.filter((item) => item.action.kind !== "new-thread");

  return (
    <div className="flex flex-col p-1">
      {state.isHomeActive ? null : (
        <button
          type="button"
          className={MENU_ITEM}
          onClick={() => {
            state.actions.goHome();
            dismiss();
          }}
        >
          <Icon
            name="Home"
            className="size-4 shrink-0 text-muted-foreground/70"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">Back to threads</span>
        </button>
      )}
      {menuItems.map((item) => {
        const isActive = item.id === state.activeItemId;
        return (
          <button
            key={item.id}
            type="button"
            disabled={item.isDisabled || item.isLoading}
            aria-busy={item.isLoading || undefined}
            aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              MENU_ITEM,
              isActive && "bg-state-active text-foreground",
            )}
            onClick={() => {
              state.actions.activate(item.id, { target: "current" });
              dismiss();
            }}
          >
            <SidebarNavigationIcon icon={item.icon} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.shortcut === null ? null : (
              <span className="shrink-0 text-subtle-foreground">
                {item.shortcut.label}
              </span>
            )}
          </button>
        );
      })}
      <div className="my-1 h-px bg-muted" />
      <button
        type="button"
        className={MENU_ITEM}
        onClick={() => {
          state.actions.openCustomize();
          dismiss();
        }}
      >
        <Icon
          name="SlidersHorizontal"
          className="size-4 shrink-0 text-muted-foreground/70"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">Customize…</span>
      </button>
    </div>
  );
}
