import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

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

/** Every cloud host counts as one machine. */
export const CLOUD_MACHINE_KEY = "cloud";

/** The machine a thread runs on: its host, or every cloud host as one. */
export interface ThreadMachine {
  /** The host's id, or `CLOUD_MACHINE_KEY`. */
  key: string;
  name: string;
  kind: MachineKind | "cloud" | null;
}

export function machineOfThread(
  thread: PluginSidebarThread,
  cloudHostIds: ReadonlySet<string> | null,
): ThreadMachine | null {
  const id = thread.host?.id?.trim();
  if (!id) return null;
  if (cloudHostIds?.has(id)) return { key: CLOUD_MACHINE_KEY, name: "Cloud", kind: "cloud" };
  return { key: id, name: shortMachineName(thread.host?.name) ?? id, kind: machineKind(thread.host?.name) };
}

/** A machine the list's threads run on, and how many have a turn running there now. */
export interface MachineTally extends ThreadMachine {
  working: number;
}

const KIND_ORDER: Record<string, number> = { mini: 0, laptop: 1, other: 2, cloud: 3 };

/**
 * The machines the threads run on, in a fixed order (the Mac mini, laptops,
 * other hosts by name, then the cloud) so a toggle never moves as counts change.
 */
export function tallyMachines(
  threads: readonly PluginSidebarThread[],
  isWorking: (thread: PluginSidebarThread) => boolean,
  cloudHostIds: ReadonlySet<string> | null,
): MachineTally[] {
  const tallies = new Map<string, MachineTally>();
  for (const thread of threads) {
    const machine = machineOfThread(thread, cloudHostIds);
    if (machine === null) continue;
    const tally = tallies.get(machine.key) ?? { ...machine, working: 0 };
    if (isWorking(thread)) tally.working += 1;
    tallies.set(machine.key, tally);
  }
  return [...tallies.values()].sort(
    (a, b) =>
      (KIND_ORDER[a.kind ?? "other"] ?? 2) - (KIND_ORDER[b.kind ?? "other"] ?? 2) ||
      a.name.localeCompare(b.name) ||
      a.key.localeCompare(b.key),
  );
}

export function sameTallies(a: readonly MachineTally[], b: readonly MachineTally[]): boolean {
  return (
    a.length === b.length &&
    a.every((tally, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        tally.key === other.key &&
        tally.name === other.name &&
        tally.kind === other.kind &&
        tally.working === other.working
      );
    })
  );
}

/**
 * The focus the machine toggles can still show: a machine among two or more
 * listed, the same rule the toggles draw on. Otherwise null, so a fade never
 * outlives the toggle that would lift it.
 */
export function keptMachineFocus(focus: string | null, machines: readonly MachineTally[]): string | null {
  return focus !== null && machines.length >= 2 && machines.some((machine) => machine.key === focus) ? focus : null;
}
