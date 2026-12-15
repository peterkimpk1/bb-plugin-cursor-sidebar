/**
 * Which machine a thread runs on, said briefly. The host name is the owner's
 * ("Peter’s Mac Mini"), so the possessive repeats on every row and is dropped;
 * a Mac mini and a laptop get a glyph, anything else keeps its name.
 */

/** "Peter’s Mac Mini" → "Mac Mini". */
export function shortMachineName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^[^\s]+['’]s\s+/u, "") || trimmed;
}

/** Which glyph stands for a machine: the Mac mini box, a laptop, or none (name it instead). */
export type MachineKind = "mini" | "laptop";

export function machineKind(name: string | null | undefined): MachineKind | null {
  if (!name) return null;
  if (/\bmini\b/i.test(name)) return "mini";
  if (/macbook|\bmbp\b|laptop/i.test(name)) return "laptop";
  return null;
}
