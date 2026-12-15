import { useCallback, useEffect, useState } from "react";

/**
 * An on/off preference for one window, such as whether the Inbox is open.
 * sessionStorage holds it per window, so two windows can show different lists;
 * localStorage seeds a new window with the last choice made anywhere. Either
 * store may be missing (a private window, blocked site data): the flag then
 * lives in memory for this mount.
 */
export function useWindowFlag(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      const stored = window.sessionStorage.getItem(key) ?? window.localStorage.getItem(key);
      return stored === "on";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem(key, on ? "on" : "off");
      window.localStorage.setItem(key, on ? "on" : "off");
    } catch {
      // Best effort; the in-memory value still drives this mount.
    }
  }, [key, on]);
  const set = useCallback((next: boolean) => setOn(next), []);
  return [on, set];
}
