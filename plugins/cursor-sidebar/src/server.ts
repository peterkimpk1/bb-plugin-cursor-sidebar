// bb-plugin-cursor-sidebar backend — order overlay, view prefs, project icons,
// and the `bb cursor-sidebar icon` command.
//
// This state lives in the plugin's own SQLite database, never on a BB thread.
// Uninstalling the plugin removes it. Native BB projects, threads, pins and
// folders stay on the host.
//
// Derived from bb-plugin-thread-inbox (MIT, Copyright (c) 2026 Michael Yong);
// see THIRD-PARTY-NOTICES.md at the repository root.
import { PROJECT_ICON_GLYPHS_METHOD } from "@wy3z/bb-suite/contracts";
import { serveProjectIconGlyphs } from "@wy3z/bb-suite/project-icon/server";
import { execFile } from "node:child_process";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  CLOUD_HOSTS_CHANNEL,
  DISMISSED_MERGES_CHANNEL,
  INBOX_AUTO_CHANNEL,
  PROJECT_ICON_CHANNEL,
  SIDEBAR_VIEW_CHANNEL,
  THREAD_ORDER_CHANNEL,
  THREAD_SECTIONS_CHANNEL,
} from "./channels";
import { createCloudHostWatcher } from "./cloud-hosts";
import { registerIconCli } from "./icon-cli";
import { coerceSidebarView } from "./sidebar-view";
import { answerResultSchema, createDecisionsBridge, decisionAnswerSchema, decisionsResultSchema, sweepResultSchema } from "./decisions-bridge";
import { ANSWER_MIGRATIONS, createInboxAnswers, inboxAnswersSchema } from "./inbox-answers";
import { AUTO_OFF, createInboxAuto, inboxAutoSchema, type InboxAutoState } from "./inbox-auto";
import { BOTS_PLUGIN_ID, DISCORD_PLUGIN_ID, GITHUB_PR_STATUS_PLUGIN_ID } from "./owner-plugins";
import { createTaskSearch, findTasksResultSchema } from "./task-search";
import { createThreadRunReader } from "./thread-runs-reader";

const migrations = [
  // `snoozed_*` are kept only so an existing store migrates without a table
  // rewrite. They are cleared on load and never written again.
  `CREATE TABLE IF NOT EXISTS thread_lifecycle (
     thread_id      TEXT PRIMARY KEY,
     settled_at     INTEGER,
     snoozed_until  INTEGER,
     snoozed_at     INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS thread_order (
     scope      TEXT NOT NULL,
     thread_id  TEXT NOT NULL,
     position   INTEGER NOT NULL,
     PRIMARY KEY (scope, thread_id)
   )`,
  `CREATE TABLE IF NOT EXISTS thread_order_revision (
     scope     TEXT PRIMARY KEY,
     revision  INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS project_visibility (
     project_id  TEXT PRIMARY KEY,
     hidden      INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sidebar_view (
     id          INTEGER PRIMARY KEY CHECK (id = 1),
     json        TEXT NOT NULL,
     updated_at  INTEGER NOT NULL
   )`,
  // Appended, never inserted: the migration runner matches recorded statements
  // by index, so a new migration only ever goes at the end. A project icon is
  // this plugin's overlay on a native project; the SDK has no field for it.
  `CREATE TABLE IF NOT EXISTS project_icon (
     project_id  TEXT PRIMARY KEY,
     icon        TEXT NOT NULL,
     updated_at  INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS inbox_auto (
     id          INTEGER PRIMARY KEY CHECK (id = 1),
     json        TEXT NOT NULL,
     updated_at  INTEGER NOT NULL
   )`,
  ...ANSWER_MIGRATIONS,
  `CREATE TABLE IF NOT EXISTS dismissed_merge (
     url          TEXT PRIMARY KEY,
     dismissed_at INTEGER NOT NULL
   )`,
];

const scopeSchema = z.string().trim().min(1).max(400);

// The overlay only guarantees a non-empty string; glyph, emoji and monogram
// payloads are validated in the app against the icon registry and palette,
// never by importing React code here. 200 chars fits the longest encoded
// form (`glyph:<Name>:<color>` plus headroom) well under the image cap.
const projectIconRowSchema = z.object({
  projectId: z.string(),
  icon: z.string(),
});

// An uploaded icon is stored inline as a PNG data URL. The app shrinks it to
// 64px before sending, so the cap is generous headroom, not a working size.
const PROJECT_ICON_IMAGE_PREFIX = "data:image/png;base64,";
const projectIconSchema = z.union([
  z.string().trim().min(1).max(200),
  z
    .string()
    .max(256 * 1024)
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/)
    .refine((value) => value.length > PROJECT_ICON_IMAGE_PREFIX.length),
]);

const viewGroupBySchema = z.enum(["workspace", "updated", "status", "activity", "environment", "none"]);
const viewConversationOrderSchema = z.enum(["updated", "status"]);
const viewGroupOrderSchema = z.enum(["manual", "updated"]);
/** How the project list is arranged: by hand, or by each project's worst status. */
const viewProjectOrderSchema = z.enum(["manual", "status"]);
const viewStatusFilterSchema = z.enum(["input", "failed", "working", "unread", "idle", "draft"]);
const viewPrFilterSchema = z.enum(["draft", "open", "merged", "closed", "none"]);
/** The Updated grouping's buckets, reused verbatim as the age filter. */
const viewAgeFilterSchema = z.enum([
  "Today",
  "Yesterday",
  "Last 7 days",
  "Last 30 days",
  "Older",
]);
const sidebarViewSchema = z
  .object({
    groupBy: viewGroupBySchema,
    sortConversationsBy: viewConversationOrderSchema,
    sortGroupsBy: viewGroupOrderSchema,
    sortProjectsBy: viewProjectOrderSchema.default("manual"),
    // Absent on a view written before the setting existed: the default page of
    // 10, never a validation failure. `null` is "All".
    threadsPerGroup: z
      .union([z.literal(5), z.literal(10), z.literal(20), z.literal(50)])
      .nullable()
      .default(10),
    statusFilter: z.array(viewStatusFilterSchema).max(6),
    // Absent on a view written before the age filter existed: the default is
    // every bucket, never a validation failure.
    ageFilter: z
      .array(viewAgeFilterSchema)
      .max(5)
      .default(["Today", "Yesterday", "Last 7 days", "Last 30 days", "Older"]),
    environmentFilter: z.array(z.string().trim().min(1).max(200)).max(200).nullable(),
    // Absent on a view written before the project filter existed; a missing
    // list is "every project", never a validation failure.
    projectFilter: z
      .array(z.string().trim().min(1).max(200))
      .max(200)
      .nullable()
      .default(null),
    prFilter: z.array(viewPrFilterSchema).max(5).nullable().default(null),
    // Discord channels to show ("astra", or "__not_discord__" for runs not
    // started from Discord). Absent on an older view: every channel.
    channelFilter: z
      .array(z.string().trim().min(1).max(200))
      .max(200)
      .nullable()
      .default(null),
    show: z.object({
      updated: z.boolean(),
      environment: z.boolean(),
      branch: z.boolean(),
      host: z.boolean(),
      pr: z.boolean(),
      // Absent on a view written before the toggle existed; a missing flag is
      // the default (shown), never a validation failure.
      providerIcons: z.boolean().default(true),
      projectIcons: z.boolean().default(true),
      // The model the thread last ran ("Opus 5.5 high"), and the Discord mark
      // on runs started from Discord. Absent on an older view: shown.
      model: z.boolean().default(true),
      discord: z.boolean().default(true),
      // The machine toggles beside the Inbox. Absent on an older view: shown.
      machineToggles: z.boolean().default(true),
    }),
  })
  .strict();
export type SidebarView = z.infer<typeof sidebarViewSchema>;
export { sidebarViewSchema };

// Optional Workspaces plugin integration (see src/workspace-tabs.ts). These
// SDK calls are newer than this plugin's minimum SDK, so they are typed here
// and feature-detected at runtime.
const WORKSPACES_PLUGIN_ID = "workspaces";
const WORKSPACES_CHECK_MS = 30_000;

interface WorkspaceTabsSdk {
  threads: {
    experimental_listPluginMetadata?: (args: { pluginId: string; threadIds: readonly string[] }) => Promise<{
      threads: { threadId: string; metadata: Record<string, unknown> }[];
    }>;
  };
  plugins?: {
    list?: () => Promise<{ plugins: { id: string; enabled: boolean; status?: string }[] }>;
  };
}

let workspacesCheck: { at: number; running: boolean } | null = null;

async function workspacesPluginRunning(sdk: WorkspaceTabsSdk): Promise<boolean> {
  if (workspacesCheck && Date.now() - workspacesCheck.at < WORKSPACES_CHECK_MS) return workspacesCheck.running;
  let running = false;
  try {
    const result = await sdk.plugins?.list?.();
    const plugin = result?.plugins.find((entry) => entry.id === WORKSPACES_PLUGIN_ID);
    running = plugin !== undefined && plugin.enabled && (plugin.status === undefined || plugin.status === "running");
  } catch {
    running = false;
  }
  workspacesCheck = { at: Date.now(), running };
  return running;
}

const threadRunSchema = z.object({
  threadId: z.string(),
  /** The model id the latest turn ran on; null before a first turn. */
  model: z.string().nullable(),
  /** That model's short display name, e.g. "Opus 5.5" or "Sol 6.1". */
  modelLabel: z.string().nullable(),
  reasoningLevel: z.string().nullable(),
  /** When the running turn started (epoch ms); null when not asked or unknown. */
  turnStartedAt: z.number().nullable(),
});
export type ThreadRun = z.infer<typeof threadRunSchema>;
export type {
  DecisionAnswer,
  DecisionDelivery,
  DecisionProject,
  DecisionRow,
  DecisionsResult,
  SweepResult,
  UndeliveredAnswer,
} from "./decisions-bridge";
export type { FindTasksResult, TaskResult } from "./task-search";

/**
 * A run the Discord plugin started carries a Discord mark and its channel.
 * The channel comes from that plugin's own records through its
 * `threads.channels` read; this sidebar never talks to Discord. Only a channel
 * record's id leaves that plugin, and only one shaped like one is shown here,
 * so no Discord text reaches a row.
 */
const DISCORD_THREAD_ID = /^thr_[a-z0-9_-]{1,64}$/;
const DISCORD_CHANNEL_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const botSchema = z.object({ id: z.string().min(1), name: z.string() });
const botBindingSchema = z.object({ threadId: z.string().min(1), botId: z.string().min(1) });

/** The subset of bots-sidebar's `bots_list` output this plugin reads. */
const botsListUpstreamSchema = z.object({
  bots: z.array(botSchema),
  threadBindings: z.array(botBindingSchema),
  /**
   * Each live conversation's owner as bots-sidebar resolves it: binding, else
   * parent, then fork source. BB's sidebar feed has no fork source, so forks
   * need this. Older bots-sidebar versions do not send it.
   */
  threadOwners: z.array(botBindingSchema).optional(),
});

const botsListOutputSchema = z.object({
  /** False when bots-sidebar is not installed, disabled, or its call failed. */
  available: z.boolean(),
  reason: z.string().nullable(),
  bots: z.array(botSchema),
  threadBindings: z.array(botBindingSchema),
  /** Null when bots-sidebar sent no resolved owners; rows then follow parent links only. */
  threadOwners: z.array(botBindingSchema).nullable(),
});
export type BotsListResult = z.infer<typeof botsListOutputSchema>;

const decisionTargetSchema = z.object({ projectId: z.string().trim().min(1), taskId: z.string().trim().min(1) });

export const cursorSidebarRpcContract = defineRpcContract({
  botsList: {
    input: z.object({}),
    output: botsListOutputSchema,
  },
  discordChannels: {
    input: z.object({ threadIds: z.array(z.string().min(1)).max(200) }),
    output: z.object({ channels: z.record(z.string(), z.string()) }),
  },
  threadRuns: {
    // A row's model line and running-turn timer; the sidebar feed has neither.
    input: z.object({
      threads: z
        .array(
          z.object({
            threadId: z.string().trim().min(1),
            providerId: z.string().trim().min(1),
            working: z.boolean(),
          }),
        )
        .max(500),
    }),
    output: z.object({ runs: z.array(threadRunSchema) }),
  },
  decisions: {
    // Opsdesk's decision queue for every project with a Tasks project.
    input: z.object({ fresh: z.boolean().optional() }),
    output: decisionsResultSchema,
  },
  answerDecision: {
    input: decisionTargetSchema.extend({ answer: decisionAnswerSchema }),
    output: answerResultSchema,
  },
  closeDecisionAnsweredElsewhere: {
    // Close a decision already answered in a conversation; nobody is sent anything.
    input: decisionTargetSchema.extend({ note: z.string().max(4000) }),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
  clearAnsweredDecisions: {
    // The Inbox's refresh: close every decision a thread already recorded the owner's answer for.
    input: z.object({}),
    output: sweepResultSchema,
  },
  retryDecisionDelivery: {
    // Send a recorded answer to its asking thread again.
    input: decisionTargetSchema,
    output: answerResultSchema,
  },
  acknowledgeDecisionDelivery: {
    // Leave an answer undelivered on purpose.
    input: decisionTargetSchema,
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
  mergePullRequest: {
    // The Inbox's Merge: GitHub PR Status merges the environment's pull request.
    input: z.object({ environmentId: z.string().trim().min(1), method: z.enum(["merge", "squash", "rebase"]) }),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
  dismissedMerges: {
    // Pull request URLs the owner hid from the Inbox without merging or closing them.
    input: z.object({}),
    output: z.object({ urls: z.array(z.string()) }),
  },
  dismissMerge: {
    input: z.object({ url: z.string().trim().min(1).max(1000) }),
    output: z.object({ urls: z.array(z.string()) }),
  },
  findTasks: {
    // Find's task results: a task key, a slice code, epic letters or words.
    input: z.object({ query: z.string().max(200) }),
    output: findTasksResultSchema,
  },
  transcript: {
    input: z.object({ threadId: z.string().startsWith("thr_").max(100) }),
    output: z.object({ text: z.string() }),
  },
  listWorkspaces: {
    input: z.object({ environmentIds: z.array(z.string().min(1)).max(100) }),
    output: z.object({
      workspaces: z.array(
        z.object({
          environmentId: z.string(),
          path: z.string().nullable(),
          name: z.string().nullable(),
          hostId: z.string(),
        }),
      ),
    }),
  },
  listWorkspaceTabs: {
    input: z.object({ threadIds: z.array(z.string().min(1)).max(100) }),
    output: z.object({
      available: z.boolean(),
      threads: z.array(
        z.object({
          threadId: z.string(),
          workspaceId: z.string().nullable(),
          workspaceName: z.string().nullable(),
        }),
      ),
    }),
  },
  primaryHost: {
    input: z.object({}),
    output: z.object({ hostId: z.string().nullable() }),
  },
  cloudHosts: {
    input: z.object({}),
    output: z.object({ hostIds: z.array(z.string()) }),
  },
  deleteNativeProject: {
    input: z.object({ projectId: z.string().trim().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  listProjectIcons: {
    input: z.object({}),
    output: z.object({ icons: z.array(projectIconRowSchema) }),
  },
  iconGlyphs: PROJECT_ICON_GLYPHS_METHOD,
  setProjectIcon: {
    input: z.object({
      projectId: z.string().trim().min(1),
      icon: projectIconSchema.nullable(),
    }),
    output: z.object({ icons: z.array(projectIconRowSchema) }),
  },
  sidebarView: {
    input: z.object({}),
    output: z.object({ view: sidebarViewSchema.nullable() }),
  },
  setSidebarView: {
    input: z.object({ view: sidebarViewSchema }),
    output: z.object({ view: sidebarViewSchema }),
  },
  /** Whether the Inbox takes the first answer by itself, and what it took lately. */
  inboxAuto: {
    input: z.object({}),
    output: inboxAutoSchema,
  },
  setInboxAuto: {
    input: z.object({ enabled: z.boolean().optional(), questions: z.boolean().optional(), approvals: z.boolean().optional() }).strict(),
    output: inboxAutoSchema,
  },
  /** What was answered lately, by the owner and by Auto. */
  inboxAnswers: {
    input: z.object({}),
    output: inboxAnswersSchema,
  },
  listThreadOrders: {
    input: z.object({}),
    output: z.object({
      orders: z.array(
        z.object({
          scope: z.string(),
          threadIds: z.array(z.string()),
          revision: z.number().int().nonnegative(),
        }),
      ),
    }),
  },
  reorderThreads: {
    input: z
      .object({
        scope: scopeSchema,
        threadIds: z.array(z.string().trim().min(1)).max(10_000),
        expectedRevision: z.number().int().nonnegative(),
      })
      .strict(),
    output: z.object({
      threadIds: z.array(z.string()),
      revision: z.number().int().nonnegative(),
      applied: z.boolean(),
    }),
  },
  listThreadSections: {
    input: z.object({}),
    output: z.object({
      sections: z.array(z.object({ id: z.string(), name: z.string() })),
    }),
  },
  renameThreadSection: {
    input: z.object({
      id: z.string().trim().min(1),
      name: z.string().trim().min(1).max(200),
    }),
    output: z.object({ section: z.object({ id: z.string(), name: z.string() }) }),
  },
  deleteThreadSection: {
    input: z.object({ id: z.string().trim().min(1) }),
    output: z.object({ updatedThreadCount: z.number().int().nonnegative() }),
  },
  setThreadSection: {
    input: z.object({
      threadIds: z.array(z.string().trim().min(1)).min(1).max(500),
      sectionId: z.string().trim().min(1).nullable(),
    }),
    output: z.object({
      updated: z.array(z.string()),
      failed: z.array(z.string()),
    }),
  },
  setThreadParent: {
    input: z.object({
      threadId: z.string().trim().min(1),
      parentThreadId: z.string().trim().min(1).nullable(),
    }),
    output: z.object({
      threadId: z.string(),
      parentThreadId: z.string().nullable(),
    }),
  },
});

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  const readThreadRuns = createThreadRunReader(bb.sdk);
  const inboxAnswers = createInboxAnswers({ sdk: bb.sdk, db, warn: (message) => bb.log.warn(message) });
  const bridge = createDecisionsBridge(bb.sdk);
  const decisions: typeof bridge = {
    ...bridge,
    async list(fresh) {
      const result = await bridge.list(fresh);
      inboxAnswers.observe(result);
      return result;
    },
  };
  const taskSearch = createTaskSearch(bb.sdk);

  const readIcons = (): Array<{ projectId: string; icon: string }> =>
    (
      db
        .prepare(`SELECT project_id, icon FROM project_icon ORDER BY project_id`)
        .all() as Array<{ project_id: string; icon: string }>
    ).map((row) => ({ projectId: row.project_id, icon: row.icon }));

  const writeIcon = (projectId: string, icon: string | null): void => {
    if (icon === null) {
      db.prepare(`DELETE FROM project_icon WHERE project_id = ?`).run(projectId);
      return;
    }
    db.prepare(
      `INSERT INTO project_icon (project_id, icon, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET icon = excluded.icon, updated_at = excluded.updated_at`,
    ).run(projectId, icon, Date.now());
  };

  // Every icon write goes through here so open sidebars reload, whether it came
  // from the picker or from `bb cursor-sidebar icon`.
  const saveIcon = (projectId: string, icon: string | null): void => {
    writeIcon(projectId, icon);
    bb.realtime.publish(PROJECT_ICON_CHANNEL, { projectId });
  };

  registerIconCli(bb, {
    read: (projectId) =>
      (
        db.prepare(`SELECT icon FROM project_icon WHERE project_id = ?`).get(projectId) as
          | { icon: string }
          | undefined
      )?.icon ?? null,
    save: saveIcon,
  });

  const readSidebarView = (): SidebarView | null => {
    const row = db
      .prepare(`SELECT json FROM sidebar_view WHERE id = 1`)
      .get() as { json: string } | undefined;
    if (row === undefined) return null;
    try {
      const parsed = sidebarViewSchema.safeParse(JSON.parse(row.json));
      if (parsed.success) return parsed.data;
      // A row written by an older client can carry a value this version no
      // longer accepts (a removed enum, a stale shape). Coerce it the same way
      // the app does rather than discarding every stored choice.
      return coerceSidebarView(JSON.parse(row.json));
    } catch {
      return null;
    }
  };

  const writeSidebarView = (view: SidebarView): void => {
    db.prepare(
      `INSERT INTO sidebar_view (id, json, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
    ).run(JSON.stringify(view), Date.now());
  };

  const readInboxAuto = (): InboxAutoState => {
    const row = db.prepare(`SELECT json FROM inbox_auto WHERE id = 1`).get() as { json: string } | undefined;
    if (row === undefined) return AUTO_OFF;
    try {
      return inboxAutoSchema.parse(JSON.parse(row.json));
    } catch {
      // Unreadable means off: it must never answer on a guess.
      return AUTO_OFF;
    }
  };
  const inboxAuto = createInboxAuto({
    sdk: bb.sdk,
    decisions,
    read: readInboxAuto,
    write: (state) => {
      db.prepare(
        `INSERT INTO inbox_auto (id, json, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
      ).run(JSON.stringify(state), Date.now());
    },
    changed: () => bb.realtime.publish(INBOX_AUTO_CHANNEL, {}),
    warn: (message) => bb.log.warn(message),
  });
  bb.events.on("interaction.pending", async ({ thread, interaction }) => {
    inboxAnswers.onInteraction(thread, interaction);
    await inboxAuto.onInteraction(thread, interaction);
  });
  bb.background.schedule("inbox-auto", "* * * * *", async () => {
    await inboxAuto.sweep();
    await inboxAnswers.sweep(() => decisions.list(false));
  });

  const readOrders = () => {
    const rows = db
      .prepare(`SELECT scope, thread_id FROM thread_order ORDER BY scope, position`)
      .all() as Array<{ scope: string; thread_id: string }>;
    const revisions = new Map(
      (
        db
          .prepare(`SELECT scope, revision FROM thread_order_revision`)
          .all() as Array<{ scope: string; revision: number }>
      ).map((row) => [row.scope, row.revision]),
    );
    const grouped = new Map<string, string[]>();
    // Seed from the revisions so a scope whose ids were all removed still
    // reports its revision, instead of looking like revision 0 to a client.
    for (const scope of revisions.keys()) grouped.set(scope, []);
    for (const row of rows) {
      const held = grouped.get(row.scope);
      if (held) held.push(row.thread_id);
      else grouped.set(row.scope, [row.thread_id]);
    }
    return [...grouped.entries()].map(([scope, threadIds]) => ({
      scope,
      threadIds,
      revision: revisions.get(scope) ?? 0,
    }));
  };

  const cloudHosts = createCloudHostWatcher({
    list: (signal) => bb.sdk.hosts.list({ includeCreating: true, signal }),
    publish: () => bb.realtime.publish(CLOUD_HOSTS_CHANNEL, {}),
  });
  const unsubscribeHosts = bb.sdk.subscribe({
    event: "host:changed",
    callback: () => cloudHosts.notify(),
  });
  bb.onDispose(() => {
    unsubscribeHosts();
    cloudHosts.dispose();
  });

  bb.rpc.register(cursorSidebarRpcContract, {
    transcript: ({ threadId }) =>
      new Promise((resolve, reject) => {
        execFile(
          process.env.BB_CLI || "bb",
          ["thread", "log", threadId, "--all", "--format", "minimal"],
          { timeout: 30_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
          (error, stdout, stderr) => {
            if (error) reject(new Error((stderr || error.message).trim().split("\n")[0] ?? "bb thread log failed"));
            else resolve({ text: stdout });
          },
        );
      }),
    async listWorkspaces({ environmentIds }) {
      const workspaces = await Promise.all(
        [...new Set(environmentIds)].map(async (environmentId) => {
          try {
            const env = await bb.sdk.environments.get({ environmentId });
            return {
              environmentId,
              path: env.path,
              name: env.name,
              hostId: env.hostId,
            };
          } catch {
            return null;
          }
        }),
      );
      return { workspaces: workspaces.filter((env) => env !== null) };
    },
    async listWorkspaceTabs({ threadIds }) {
      const sdk = bb.sdk as unknown as WorkspaceTabsSdk;
      const list = sdk.threads.experimental_listPluginMetadata;
      if (typeof list !== "function" || !(await workspacesPluginRunning(sdk))) {
        return { available: false, threads: [] };
      }
      try {
        const result = await list.call(sdk.threads, { pluginId: WORKSPACES_PLUGIN_ID, threadIds });
        return {
          available: true,
          threads: result.threads.map(({ threadId, metadata }) => ({
            threadId,
            workspaceId: typeof metadata.workspaceId === "string" && metadata.workspaceId ? metadata.workspaceId : null,
            workspaceName:
              typeof metadata.workspaceName === "string" && metadata.workspaceName.trim()
                ? metadata.workspaceName.trim()
                : null,
          })),
        };
      } catch {
        return { available: false, threads: [] };
      }
    },
    async primaryHost() {
      const config = await bb.sdk.system.config();
      return { hostId: config.primaryHostId };
    },
    async cloudHosts() {
      return { hostIds: await cloudHosts.read() };
    },
    async deleteNativeProject({ projectId }) {
      await bb.sdk.projects.delete({ projectId });
      db.prepare(`DELETE FROM project_icon WHERE project_id = ?`).run(projectId);
      return { ok: true as const };
    },
    iconGlyphs: (input) => serveProjectIconGlyphs(input),
    listProjectIcons() {
      return { icons: readIcons() };
    },
    setProjectIcon({ projectId, icon }) {
      saveIcon(projectId, icon);
      return { icons: readIcons() };
    },
    sidebarView() {
      return { view: readSidebarView() };
    },
    setSidebarView({ view }) {
      writeSidebarView(view);
      bb.realtime.publish(SIDEBAR_VIEW_CHANNEL, {});
      return { view };
    },
    inboxAuto() {
      return inboxAuto.state();
    },
    inboxAnswers() {
      return inboxAnswers.list();
    },
    setInboxAuto(change) {
      return inboxAuto.set(change);
    },
    async listThreadOrders() {
      return { orders: readOrders() };
    },
    async reorderThreads({ scope, threadIds, expectedRevision }) {
      const uniqueIds = [...new Set(threadIds)];
      const replace = db.transaction((ids: readonly string[]) => {
        const revisionRow = db
          .prepare(`SELECT revision FROM thread_order_revision WHERE scope = ?`)
          .get(scope) as { revision: number } | undefined;
        const revision = revisionRow?.revision ?? 0;
        if (revision !== expectedRevision) return { applied: false, revision };
        db.prepare(`DELETE FROM thread_order WHERE scope = ?`).run(scope);
        const insert = db.prepare(
          `INSERT INTO thread_order (scope, thread_id, position) VALUES (?, ?, ?)`,
        );
        ids.forEach((threadId, position) => insert.run(scope, threadId, position));
        const nextRevision = revision + 1;
        db.prepare(
          `INSERT INTO thread_order_revision (scope, revision) VALUES (?, ?)
           ON CONFLICT(scope) DO UPDATE SET revision = excluded.revision`,
        ).run(scope, nextRevision);
        return { applied: true, revision: nextRevision };
      });
      const result = replace(uniqueIds);
      if (result.applied) {
        bb.realtime.publish(THREAD_ORDER_CHANNEL, { scope });
        return { threadIds: uniqueIds, revision: result.revision, applied: true };
      }
      const current = readOrders().find((order) => order.scope === scope);
      return {
        threadIds: current?.threadIds ?? [],
        revision: result.revision,
        applied: false,
      };
    },
    async listThreadSections() {
      try {
        const sections = await bb.sdk.threadSections.list();
        return { sections: sections.map((section) => ({ id: section.id, name: section.name })) };
      } catch {
        throw new Error("Thread sections are unavailable on this host.");
      }
    },
    async renameThreadSection({ id, name }) {
      const section = await bb.sdk.threadSections.update({ id, name });
      bb.realtime.publish(THREAD_SECTIONS_CHANNEL, { id: section.id });
      return { section: { id: section.id, name: section.name } };
    },
    async deleteThreadSection({ id }) {
      const result = await bb.sdk.threadSections.delete({ id });
      bb.realtime.publish(THREAD_SECTIONS_CHANNEL, { id });
      return { updatedThreadCount: result.updatedThreadCount };
    },
    async setThreadSection({ threadIds, sectionId }) {
      const uniqueIds = [...new Set(threadIds)];
      const updated: string[] = [];
      const failed: string[] = [];
      for (const threadId of uniqueIds) {
        try {
          await bb.sdk.threads.update({ threadId, sectionId });
          updated.push(threadId);
        } catch {
          failed.push(threadId);
        }
      }
      return { updated, failed };
    },
    async setThreadParent({ threadId, parentThreadId }) {
      await bb.sdk.threads.update({ threadId, parentThreadId });
      return { threadId, parentThreadId };
    },
    async botsList(): Promise<BotsListResult> {
      try {
        const upstream = await bb.sdk.plugins.callRpc({
          pluginId: BOTS_PLUGIN_ID,
          method: "bots_list",
          input: null,
          outputSchema: botsListUpstreamSchema,
        });
        return {
          available: true,
          reason: null,
          bots: upstream.bots,
          threadBindings: upstream.threadBindings,
          threadOwners: upstream.threadOwners ?? null,
        };
      } catch (cause) {
        // Not installed, disabled, or failing: rows name no bot.
        return {
          available: false,
          reason: cause instanceof Error ? cause.message : String(cause),
          bots: [],
          threadBindings: [],
          threadOwners: null,
        };
      }
    },
    async discordChannels({ threadIds }) {
      const asked = new Set(threadIds.filter((id) => DISCORD_THREAD_ID.test(id)));
      if (asked.size === 0) return { channels: {} };
      try {
        const upstream = await bb.sdk.plugins.callRpc({
          pluginId: DISCORD_PLUGIN_ID,
          method: "threads.channels",
          input: { threadIds: [...asked] },
          outputSchema: z.object({ channels: z.record(z.string(), z.string()) }),
        });
        return {
          channels: Object.fromEntries(
            Object.entries(upstream.channels).filter(([id, channel]) => asked.has(id) && DISCORD_CHANNEL_ID.test(channel)),
          ),
        };
      } catch {
        // Not installed, disabled, older than this read, or failing: no row is marked.
        return { channels: {} };
      }
    },
    async threadRuns({ threads }) {
      return { runs: await readThreadRuns(threads) };
    },
    decisions({ fresh }) {
      return decisions.list(fresh === true);
    },
    answerDecision(input) {
      return decisions.answer(input);
    },
    closeDecisionAnsweredElsewhere(input) {
      return decisions.closeAnsweredElsewhere(input);
    },
    clearAnsweredDecisions() {
      return decisions.clearAnswered();
    },
    retryDecisionDelivery(input) {
      return decisions.retryDelivery(input);
    },
    acknowledgeDecisionDelivery(input) {
      return decisions.acknowledgeDelivery(input);
    },
    async mergePullRequest(input) {
      try {
        await bb.sdk.plugins.callRpc({
          pluginId: GITHUB_PR_STATUS_PLUGIN_ID,
          method: "merge",
          input,
          outputSchema: z.object({ message: z.string() }),
        });
      } catch (cause) {
        // GitHub's own refusal (a failing check, a conflict, branch protection) reads as it was given.
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
      // The merged row leaves the Inbox on the next read; ask for that read now, and never fail the merge over it.
      void bb.sdk.plugins
        .callRpc({ pluginId: GITHUB_PR_STATUS_PLUGIN_ID, method: "refresh", input: { environmentId: input.environmentId }, outputSchema: z.unknown() })
        .catch(() => {});
      return { ok: true, error: null };
    },
    dismissedMerges() {
      const rows = db.prepare(`SELECT url FROM dismissed_merge ORDER BY dismissed_at DESC LIMIT 500`).all() as Array<{ url: string }>;
      return { urls: rows.map((row) => row.url) };
    },
    dismissMerge({ url }) {
      db.prepare(
        `INSERT INTO dismissed_merge (url, dismissed_at) VALUES (?, ?)
         ON CONFLICT(url) DO UPDATE SET dismissed_at = excluded.dismissed_at`,
      ).run(url, Date.now());
      bb.realtime.publish(DISMISSED_MERGES_CHANNEL, {});
      const rows = db.prepare(`SELECT url FROM dismissed_merge ORDER BY dismissed_at DESC LIMIT 500`).all() as Array<{ url: string }>;
      return { urls: rows.map((row) => row.url) };
    },
    findTasks({ query }) {
      return taskSearch.find(query);
    },
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    try {
      const scopes = (
        db
          .prepare(`SELECT DISTINCT scope FROM thread_order WHERE thread_id = ?`)
          .all(thread.id) as Array<{ scope: string }>
      ).map((row) => row.scope);
      if (scopes.length === 0) return;
      // Removing an id changes the authoritative set, so the revision must
      // move too; otherwise a client holding the old revision could pass its
      // compare-and-set and write the deleted id back.
      db.transaction(() => {
        db.prepare(`DELETE FROM thread_order WHERE thread_id = ?`).run(thread.id);
        const bump = db.prepare(
          `INSERT INTO thread_order_revision (scope, revision) VALUES (?, 1)
           ON CONFLICT(scope) DO UPDATE SET revision = revision + 1`,
        );
        for (const scope of scopes) bump.run(scope);
      })();
      for (const scope of scopes) bb.realtime.publish(THREAD_ORDER_CHANNEL, { scope });
    } catch {
      // The store is closing during shutdown; its rows go with it.
    }
  });
}
