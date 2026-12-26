/**
 * What a row says about a thread's run: the model its latest turn used and,
 * while a turn runs, how long it has been going. The sidebar feed carries
 * neither, so the server reads both per thread (`threadRuns`); these helpers
 * only shape the answer for the row.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { isWorking } from "./activity";
import type { ThreadRun } from "./server";

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * A model name short enough for the row, variant first, so every family reads
 * the same way. Catalog names pass through ("Opus 5.5"); Codex and Gemini
 * names lose the family word ("GPT-6.1-Sol" -> "Sol 6.1", "Gemini 4 Neon
 * (High)" -> "Neon 4 High"); a raw id gets the same treatment when the catalog
 * had no entry for it ("claude-opus-5-5" -> "Opus 5.5").
 */
export function compactModelName(name: string): string {
  const trimmed = name.trim();
  const gpt = /^gpt-?(\d+(?:\.\d+)*)[-\s]+([a-z]+)$/i.exec(trimmed);
  if (gpt) return `${capitalize(gpt[2]!.toLowerCase())} ${gpt[1]}`;
  const gemini = /^gemini[-\s]+(\d+(?:\.\d+)*)[-\s]+([a-z]+)(?:[-\s]+\(?([a-z]+)\)?)?$/i.exec(trimmed);
  if (gemini) {
    const tier = gemini[3] ? ` ${capitalize(gemini[3].toLowerCase())}` : "";
    return `${capitalize(gemini[2]!.toLowerCase())} ${gemini[1]}${tier}`;
  }
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(trimmed);
  if (claude) return `${capitalize(claude[1]!.toLowerCase())} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  return trimmed;
}

const QUIET_LEVELS = new Set(["", "none", "off", "default"]);

/** Who makes the model; the row tints the name by it so models tell apart at a glance. */
export type ModelFamily = "claude" | "gemini" | "gpt";

function familyOf(model: string): ModelFamily | null {
  if (/\b(?:claude|opus|sonnet|haiku|fable)\b/i.test(model)) return "claude";
  if (/\b(?:gemini|neon)\b/i.test(model)) return "gemini";
  if (/\b(?:gpt|codex)\b/i.test(model)) return "gpt";
  return null;
}

export interface ModelParts {
  /** "Opus 5.5", "Neon 4 High". */
  name: string;
  /** The reasoning level, or null when it is off. */
  level: string | null;
  family: ModelFamily | null;
}

/** The model a row names, in parts: the name, its reasoning level and its family. */
export function modelParts(run: ThreadRun | null | undefined): ModelParts | null {
  const name = run?.modelLabel ?? run?.model ?? null;
  if (!name) return null;
  const level = run?.reasoningLevel?.trim().toLowerCase() ?? "";
  return {
    name,
    level: QUIET_LEVELS.has(level) ? null : level,
    family: familyOf(`${run?.model ?? ""} ${name}`),
  };
}

/** "Opus 5.5 high": the model, then its reasoning level unless that is off. */
export function modelLine(run: ThreadRun | null | undefined): string | null {
  const parts = modelParts(run);
  if (parts === null) return null;
  return parts.level === null ? parts.name : `${parts.name} ${parts.level}`;
}

const MINUTE = 60_000;

/**
 * How long the current turn has run, as coarse as the age labels it replaces:
 * "<1m", "12m", "1h 5m", "14h". `now` is the list's minute clock.
 */
export function workingForLabel(startedAt: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - startedAt) / MINUTE);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours < 10 && rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

/**
 * A turn is running right now. Background work alone (a command or agent left
 * running after the turn ended) does not count: its turn start would overstate
 * how long the thread has been busy.
 */
export function isRunningTurn(thread: PluginSidebarThread): boolean {
  if (thread.hasPendingInteraction) return false;
  // `status` is newer than the SDK types this plugin builds against.
  const status = (thread as { status?: unknown }).status;
  return status === "active" || status === "starting" || thread.indicator === "runtime";
}

/**
 * Work is going on in the thread: a turn, or a command or agent left running
 * after its turn ended, as the row's spinner shows. A thread waiting for the
 * user is not running, whatever it left behind.
 */
export function hasWorkRunning(thread: PluginSidebarThread): boolean {
  return !thread.hasPendingInteraction && (isRunningTurn(thread) || isWorking(thread));
}
