/**
 * Decisions come from the Opsdesk plugin: every open Tasks task with the
 * `decision` or `approval` label, per Opsdesk project, plus answers whose
 * asking thread was not told. A plugin's app can only call its own
 * RPC, so this server forwards to Opsdesk's `listProjects`, `getDecisions`,
 * `answerDecision` and `clearAnsweredDecisions`. Opsdesk stays the owner of what
 * a decision is, what an answer writes and which tasks count as answered; this
 * file only gathers every project's queue into one list.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Sdk = BbPluginApi["sdk"];

import { OPSDESK_PLUGIN_ID } from "./owner-plugins";

export { OPSDESK_PLUGIN_ID };

export const decisionRowSchema = z.object({
  taskId: z.string(),
  key: z.string(),
  title: z.string(),
  kind: z.enum(["decision", "approval"]).catch("decision"),
  summary: z.string().catch(""),
  /** The whole request; empty from an Opsdesk that sends only the summary. */
  request: z.string().catch(""),
  /** The thread that asked; null when the task names none, or Opsdesk is too old to say. */
  askerThreadId: z.string().nullable().catch(null),
  defaultPick: z.string().nullable().catch(null),
  dueDate: z.string().nullable().catch(null),
  isOverdue: z.boolean().catch(false),
  hasDefaulted: z.boolean().catch(false),
  parentKey: z.string().nullable().catch(null),
  parentTitle: z.string().nullable().catch(null),
});
export type DecisionRow = z.infer<typeof decisionRowSchema>;

/** An answered task whose asking thread was not told the answer. */
export const undeliveredAnswerSchema = z.object({
  taskId: z.string(),
  key: z.string(),
  title: z.string(),
  /** The answer as recorded on the task; empty when not known yet. */
  answer: z.string().catch(""),
  outcome: z.enum(["no-asker", "asker-gone", "failed", "not-sent", "interrupted"]).catch("failed"),
  threadId: z.string().nullable().catch(null),
  detail: z.string().nullable().catch(null),
});
export type UndeliveredAnswer = z.infer<typeof undeliveredAnswerSchema>;

/** What Opsdesk reports about telling the asker; null when nothing was recorded. */
export const decisionDeliverySchema = z.object({
  outcome: z.string(),
  threadId: z.string().nullable().catch(null),
  detail: z.string().nullable().catch(null),
});
export type DecisionDelivery = z.infer<typeof decisionDeliverySchema>;

export { isSettledDelivery } from "./decision-delivery";

const decisionProjectSchema = z.object({
  projectId: z.string(),
  name: z.string(),
  rows: z.array(decisionRowSchema),
  undelivered: z.array(undeliveredAnswerSchema),
  /** Why this project's queue could not be read; null when it was. */
  error: z.string().nullable(),
});
export type DecisionProject = z.infer<typeof decisionProjectSchema>;

export const decisionsResultSchema = z.object({
  /** False when Opsdesk is not installed or not answering. */
  available: z.boolean(),
  reason: z.string().nullable(),
  projects: z.array(decisionProjectSchema),
});
export type DecisionsResult = z.infer<typeof decisionsResultSchema>;

export const decisionAnswerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("accept-default") }).strict(),
  // Clears a decision that already went ahead with its default.
  z.object({ kind: z.literal("dismiss") }).strict(),
  z.object({ kind: z.literal("approve"), note: z.string().max(4000) }).strict(),
  z.object({ kind: z.literal("decline"), note: z.string().max(4000) }).strict(),
  z.object({ kind: z.literal("answer"), note: z.string().max(4000) }).strict(),
]);
export type DecisionAnswer = z.infer<typeof decisionAnswerSchema>;

const upstreamProjectsSchema = z.object({
  projects: z.array(z.object({ id: z.string(), name: z.string(), hasTasksProject: z.boolean() })),
});
// An Opsdesk without delivery tracking sends no `undelivered` and no `delivery`.
const upstreamQueueSchema = z.object({
  rows: z.array(decisionRowSchema),
  undelivered: z.array(undeliveredAnswerSchema).catch([]),
});
export const answerResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  delivery: decisionDeliverySchema.nullable().catch(null),
});
const acknowledgeResultSchema = z.object({ ok: z.boolean(), error: z.string().nullable() });

/** A decision closed because a thread had already recorded the owner's answer on its task. */
const clearedDecisionSchema = z.object({
  taskId: z.string(),
  key: z.string(),
  title: z.string(),
  /**
   * What became of the thread that asked: told the answer, the same thread
   * that recorded it, none named, gone, or the send failed. An outcome this
   * build does not know reads as failed, so it is reported instead of hidden.
   */
  asker: z.enum(["told", "recorder", "none", "gone", "failed"]).catch("failed"),
});
const upstreamSweepSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  cleared: z.array(clearedDecisionSchema).catch([]),
  failed: z.array(z.object({ key: z.string(), reason: z.string() })).catch([]),
});
export const sweepResultSchema = z.object({
  /** False when Opsdesk is missing or older than the sweep; nothing was checked. */
  supported: z.boolean(),
  cleared: z.array(clearedDecisionSchema.extend({ projectId: z.string() })),
  /** A task, or a whole project by its name, that could not be checked or closed. */
  failed: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type SweepResult = z.infer<typeof sweepResultSchema>;
/** How BB reports a call to a method the installed Opsdesk does not have. */
const UNKNOWN_METHOD = /unknown_method|has no rpc method/i;

/**
 * Every open window polls; one read serves them all for this long. Shorter
 * than the open list's poll, so a window watching the list always reads
 * Tasks as it is now.
 */
const SHARED_READ_MS = 15_000;
/**
 * Tasks rejects a paged read when tasks change mid-read, which busy agents do
 * often, so a failed project read is tried again after these pauses.
 */
const RETRY_PAUSES_MS = [300, 1_000];

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function createDecisionsBridge(sdk: Sdk) {
  let shared: { at: number; result: Promise<DecisionsResult> } | null = null;

  const read = async (): Promise<DecisionsResult> => {
    let projects: z.infer<typeof upstreamProjectsSchema>["projects"];
    try {
      ({ projects } = await sdk.plugins.callRpc({
        pluginId: OPSDESK_PLUGIN_ID,
        method: "listProjects",
        input: null,
        outputSchema: upstreamProjectsSchema,
      }));
    } catch (cause) {
      return { available: false, reason: describe(cause), projects: [] };
    }
    const queues = await Promise.all(
      projects
        .filter((project) => project.hasTasksProject)
        .map(async (project): Promise<DecisionProject> => {
          for (let attempt = 0; ; attempt++) {
            try {
              const queue = await sdk.plugins.callRpc({
                pluginId: OPSDESK_PLUGIN_ID,
                method: "getDecisions",
                input: { projectId: project.id },
                outputSchema: upstreamQueueSchema,
              });
              return { projectId: project.id, name: project.name, rows: queue.rows, undelivered: queue.undelivered, error: null };
            } catch (cause) {
              const pause = RETRY_PAUSES_MS[attempt];
              if (pause === undefined) return { projectId: project.id, name: project.name, rows: [], undelivered: [], error: describe(cause) };
              await new Promise((resolve) => setTimeout(resolve, pause));
            }
          }
        }),
    );
    return { available: true, reason: null, projects: queues };
  };

  return {
    list(fresh: boolean): Promise<DecisionsResult> {
      if (!fresh && shared !== null && Date.now() - shared.at < SHARED_READ_MS) return shared.result;
      const result = read();
      const entry = { at: Date.now(), result };
      shared = entry;
      // A read with a failed project is not shared: the next poll tries again.
      void result.then((value) => {
        if (shared === entry && (!value.available || value.projects.some((project) => project.error !== null))) shared = null;
      });
      return result;
    },
    async answer(input: { projectId: string; taskId: string; answer: DecisionAnswer }) {
      const result = await sdk.plugins.callRpc({
        pluginId: OPSDESK_PLUGIN_ID,
        method: "answerDecision",
        input,
        outputSchema: answerResultSchema,
      });
      shared = null;
      return result;
    },
    /** Close a decision already answered elsewhere; Opsdesk sends nothing. */
    async closeAnsweredElsewhere(input: { projectId: string; taskId: string; note: string }) {
      const result = await sdk.plugins.callRpc({
        pluginId: OPSDESK_PLUGIN_ID,
        method: "closeDecisionAnsweredElsewhere",
        input,
        outputSchema: acknowledgeResultSchema,
      });
      shared = null;
      return result;
    },
    /**
     * Close, in every project, the decisions a thread already recorded the
     * owner's answer for. Opsdesk decides which those are and tells the asker.
     */
    async clearAnswered(): Promise<SweepResult> {
      let projects: z.infer<typeof upstreamProjectsSchema>["projects"];
      try {
        ({ projects } = await sdk.plugins.callRpc({
          pluginId: OPSDESK_PLUGIN_ID,
          method: "listProjects",
          input: null,
          outputSchema: upstreamProjectsSchema,
        }));
      } catch {
        return { supported: false, cleared: [], failed: [] };
      }
      const result: SweepResult = { supported: true, cleared: [], failed: [] };
      await Promise.all(
        projects
          .filter((project) => project.hasTasksProject)
          .map(async (project) => {
            try {
              const swept = await sdk.plugins.callRpc({
                pluginId: OPSDESK_PLUGIN_ID,
                method: "clearAnsweredDecisions",
                input: { projectId: project.id },
                outputSchema: upstreamSweepSchema,
              });
              if (!swept.ok) {
                result.failed.push({ name: project.name, reason: swept.error ?? "Opsdesk did not check this project." });
                return;
              }
              for (const cleared of swept.cleared) result.cleared.push({ ...cleared, projectId: project.id });
              for (const failed of swept.failed) result.failed.push({ name: failed.key, reason: failed.reason });
            } catch (cause) {
              const reason = describe(cause);
              if (UNKNOWN_METHOD.test(reason)) result.supported = false;
              else result.failed.push({ name: project.name, reason });
            }
          }),
      );
      if (result.cleared.length > 0) shared = null;
      return result;
    },
    async retryDelivery(input: { projectId: string; taskId: string }) {
      const result = await sdk.plugins.callRpc({
        pluginId: OPSDESK_PLUGIN_ID,
        method: "retryDecisionDelivery",
        input,
        outputSchema: answerResultSchema,
      });
      shared = null;
      return result;
    },
    async acknowledgeDelivery(input: { projectId: string; taskId: string }) {
      const result = await sdk.plugins.callRpc({
        pluginId: OPSDESK_PLUGIN_ID,
        method: "acknowledgeDecisionDelivery",
        input,
        outputSchema: acknowledgeResultSchema,
      });
      shared = null;
      return result;
    },
  };
}
