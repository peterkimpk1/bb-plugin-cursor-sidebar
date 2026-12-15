import { useLayoutEffect, useSyncExternalStore } from "react";
import { keptMachineFocus, sameTallies, type MachineTally } from "./machine";

/**
 * What Find and the Inbox toggle share between the sidebar's header row and
 * the thread list. The two are separate components, and either can draw Find
 * and the Inbox toggle, so neither owns the state: this window-wide store does.
 *
 * - `query`: what Find holds; the list shows matches while it is not blank.
 * - `inboxOn`: the list shows the Inbox. Kept per window in sessionStorage,
 *   with localStorage seeding a new window; either may be missing, and the
 *   flag then lives in memory.
 * - `waiting`, `overdue`: the Inbox's counts, which the list works out.
 * - `machines`: the machines the list's threads run on, which the list works
 *   out; `machineFocus` is the one whose rows stay at full strength while the
 *   rest fade, or null. It lives in memory for the window.
 * - `lists`, `headers`, `findHeaders`: how many lists, headers, and headers
 *   holding Find are mounted. A header draws Find and the Inbox toggle only
 *   while this plugin's list is there to answer them; the list draws its own
 *   Find only while no header holds one, and its own Inbox toggle only while
 *   no header is mounted.
 */
export interface FindChrome {
  query: string;
  inboxOn: boolean;
  waiting: number;
  overdue: number;
  machines: readonly MachineTally[];
  machineFocus: string | null;
  lists: number;
  headers: number;
  findHeaders: number;
}

const INBOX_KEY = "bb-plugin-cursor-sidebar:inbox:v1";

function readInbox(): boolean {
  try {
    return (window.sessionStorage.getItem(INBOX_KEY) ?? window.localStorage.getItem(INBOX_KEY)) === "on";
  } catch {
    return false;
  }
}

let state: FindChrome | null = null;
const listeners = new Set<() => void>();

function current(): FindChrome {
  state ??= { query: "", inboxOn: readInbox(), waiting: 0, overdue: 0, machines: [], machineFocus: null, lists: 0, headers: 0, findHeaders: 0 };
  return state;
}

function update(patch: Partial<FindChrome> | ((now: FindChrome) => Partial<FindChrome>)) {
  const now = current();
  const next = { ...now, ...(typeof patch === "function" ? patch(now) : patch) };
  if ((Object.keys(next) as (keyof FindChrome)[]).every((key) => next[key] === now[key])) return;
  state = next;
  for (const notify of listeners) notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFindChrome(): FindChrome {
  return useSyncExternalStore(subscribe, current, current);
}

export function setFindQuery(query: string): void {
  update({ query });
}

export function setInboxOn(on: boolean): void {
  try {
    window.sessionStorage.setItem(INBOX_KEY, on ? "on" : "off");
    window.localStorage.setItem(INBOX_KEY, on ? "on" : "off");
  } catch {
    // Best effort; the in-memory value still drives this window.
  }
  update({ inboxOn: on });
}

/** Opening the Inbox clears Find, so the list shows the Inbox, not matches. */
export function toggleInbox(on: boolean): void {
  setInboxOn(on);
  if (on) setFindQuery("");
}

export function publishWaiting(waiting: number, overdue: number): void {
  update({ waiting, overdue });
}

/**
 * The list's machines. A focus whose toggle is gone (its machine left the
 * list, or one machine is left) is dropped with it, so it cannot come back
 * later without a press.
 */
export function publishMachines(machines: readonly MachineTally[]): void {
  const now = current();
  if (sameTallies(now.machines, machines)) return;
  update({ machines, machineFocus: keptMachineFocus(now.machineFocus, machines) });
}

/** Focus one machine, fading the others' rows; null shows every machine. */
export function setMachineFocus(key: string | null): void {
  update({ machineFocus: key });
}

/** The focused machine while its toggle is drawn, else null. */
export function focusedMachine(chrome: FindChrome): string | null {
  return keptMachineFocus(chrome.machineFocus, chrome.machines);
}

/**
 * Counts this component as a mounted list, header, or header holding Find
 * while it is mounted and `counted`. A layout effect, so the other side redraws
 * before the first paint and Find never shows in both places at once.
 */
export function useFindChromeMount(kind: "lists" | "headers" | "findHeaders", counted = true): void {
  useLayoutEffect(() => {
    if (!counted) return;
    update((now) => ({ [kind]: now[kind] + 1 }));
    return () => update((now) => ({ [kind]: now[kind] - 1 }));
  }, [kind, counted]);
}
