import type { CSSProperties } from "react";

/**
 * How far a row nests: one icon-and-gap step per level below its family's
 * top, so a child's status icon sits under its parent's title. Deeper than
 * four levels draws at four, so a title never runs out of room.
 */
const MAX_NEST = 4;
export function nestDepth(depth: number): number | undefined {
  return depth > 0 ? Math.min(depth, MAX_NEST) : undefined;
}
export function nestStyle(depth: number): CSSProperties | undefined {
  const level = nestDepth(depth);
  return level === undefined ? undefined : ({ "--cs-depth": level } as CSSProperties);
}
