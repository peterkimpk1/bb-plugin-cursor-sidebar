// bb-plugin-cursor-sidebar backend — order overlay, view prefs, project icons.
//
// This state lives in the plugin's own SQLite database, never on a BB thread.
// Uninstalling the plugin removes it. Native BB projects, threads, pins and
// folders stay on the host.
//
// Derived from bb-plugin-thread-inbox (MIT, Copyright (c) 2026 Michael Yong);
// see THIRD-PARTY-NOTICES.md at the repository root.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { derivedProjectName, normalizeDirectoryPath } from "./project-name";
import { coerceSidebarView } from "./sidebar-view";
import { createThreadRunReader } from "./thread-runs-reader";
import { answerResultSchema, createDecisionsBridge, decisionAnswerSchema, decisionsResultSchema } from "./decisions-bridge";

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
];

const scopeSchema = z.string().trim().min(1).max(400);

// The overlay only guarantees a non-empty string; glyph names are validated in
// the app against the icon registry, never by importing React code here.
const projectIconRowSchema = z.object({
  projectId: z.string(),
  icon: z.string(),
});

const viewGroupBySchema = z.enum(["workspace", "updated", "status", "environment"]);
const viewConversationOrderSchema = z.enum(["updated", "status"]);
const viewGroupOrderSchema = z.enum(["manual", "updated"]);
/** How the project list is arranged: by hand, or by each project's worst status. */
const viewProjectOrderSchema = z.enum(["manual", "status"]);
const viewStatusFilterSchema = z.enum(["input", "failed", "working", "unread", "idle"]);
const sidebarViewSchema = z
  .object({
    groupBy: viewGroupBySchema,
    sortConversationsBy: viewConversationOrderSchema,
    sortGroupsBy: viewGroupOrderSchema,
    sortProjectsBy: viewProjectOrderSchema.default("manual"),
    statusFilter: z.array(viewStatusFilterSchema).max(5),
    environmentFilter: z.array(z.string().trim().min(1).max(200)).max(200).nullable(),
    show: z.object({
      updated: z.boolean(),
      environment: z.boolean(),
      // Replaced the branch line. A stored view from before has no `model`
      // key (its old `branch` key is dropped), and gets the line by default.
      model: z.boolean().default(true),
      host: z.boolean(),
      pr: z.boolean(),
      // Added for NM-3625; a stored view from before has no key and shows it.
      discord: z.boolean().default(true),
    }),
  })
  .strict();
export type SidebarView = z.infer<typeof sidebarViewSchema>;
export { sidebarViewSchema };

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
  UndeliveredAnswer,
} from "./decisions-bridge";

/**
 * The Bots tab reads bots from the separate `bots-sidebar` plugin. A plugin's
 * app can only call its own RPC, so this server forwards to bots-sidebar's
 * `bots_list` / `conversation_create` through `bb.sdk.plugins.callRpc`. Only the
 * fields the tab draws are kept, and every optional piece degrades to null
 * instead of failing the whole list, so a newer bots-sidebar still renders.
 */
export const BOTS_PLUGIN_ID = "bots-sidebar";

/**
 * A run the Discord plugin started carries a Discord mark and its channel
 * (NM-3625). The channel comes from that plugin's own records through
 * its `threads.channels` read; this sidebar never talks to Discord. Only a
 * channel record's id leaves that plugin, and only one shaped like one is
 * shown here, so no Discord text reaches a row.
 */
export const DISCORD_PLUGIN_ID = "discord-notifications";
const DISCORD_THREAD_ID = /^thr_[a-z0-9_-]{1,64}$/;
const DISCORD_CHANNEL_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const botLaunchPresetSchema = z
  .object({
    execution: z
      .object({
        providerId: z.string().min(1),
        model: z.string().min(1),
        reasoningLevel: z.string().min(1),
        serviceTier: z.string().min(1).optional(),
        permissionMode: z.enum(["accept-edits", "auto", "full"]).nullable(),
      })
      .nullable(),
    workspace: z.enum(["checkout", "worktree"]),
    initialPrompt: z.string(),
  })
  .nullable()
  .optional()
  .catch(null);

/** A bot's desk model as bots-sidebar stores it in settings.json. */
const deskModelSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  reasoningLevel: z.string().min(1),
  serviceTier: z.string().min(1).optional(),
});
export type DeskModel = z.infer<typeof deskModelSchema>;
const deskOverrideSchema = deskModelSchema.extend({ until: z.string().min(1) });

const botSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  role: z.string().catch(""),
  avatar: z
    .object({
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      shape: z.string().optional(),
      expression: z.string().optional(),
      motion: z.string().optional(),
    })
    .nullable()
    .optional()
    .catch(null),
  hostId: z.string().nullable().optional().catch(null),
  mainThreadId: z.string().nullable().optional().catch(null),
  threadOrder: z.array(z.string()).optional().catch(undefined),
  linkedProjectIds: z.array(z.string()).optional().catch(undefined),
  legacyHomeProjectId: z.string().nullable().optional().catch(null),
  // When bots-sidebar retired the bot. A retired bot stays in bots_list, so
  // its conversations keep their owner, but the Bots tab leaves it out.
  retiredAt: z.string().nullable().optional().catch(null),
  launchPreset: botLaunchPresetSchema,
  // Only the desk keys of the bot's private settings reach this plugin.
  settings: z
    .object({
      desk: deskModelSchema.nullable().optional().catch(null),
      deskOverride: deskOverrideSchema.nullable().optional().catch(null),
    })
    .optional()
    .catch(undefined),
});
export type BotSummary = z.infer<typeof botSchema>;

const deskStatusSchema = z.object({
  botId: z.string().min(1),
  deskId: z.string().nullable(),
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  contextTokens: z.number().nullable().catch(null),
  liveChildren: z.number().int().nonnegative().catch(0),
  desk: deskModelSchema.nullable().catch(null),
  deskOverride: deskOverrideSchema.nullable().catch(null),
  effective: deskModelSchema.nullable().catch(null),
});
export type DeskStatus = z.infer<typeof deskStatusSchema>;

const deskReplaceResultSchema = z.object({
  botId: z.string().min(1),
  oldDeskId: z.string().nullable(),
  newDeskId: z.string().nullable(),
  moved: z.array(z.string()),
  automationsRetargeted: z.array(z.string()),
  automationsPending: z.array(z.string()).optional(),
  skipped: z.string().optional(),
  error: z.string().optional(),
});
export type DeskReplaceResult = z.infer<typeof deskReplaceResultSchema>;

const botBindingSchema = z.object({ threadId: z.string().min(1), botId: z.string().min(1) });
const botProjectOwnerSchema = z.object({ projectId: z.string().min(1), botId: z.string().min(1) });

/** The subset of bots-sidebar's `bots_list` output this plugin reads. */
const botsListUpstreamSchema = z.object({
  bots: z.array(botSchema),
  threadBindings: z.array(botBindingSchema),
  personalProjectId: z.string().nullable().optional().catch(null),
  projectOwners: z.array(botProjectOwnerSchema).optional().catch(undefined),
});

export const botsListOutputSchema = z.object({
  /** False when bots-sidebar is not installed, disabled, or its call failed. */
  available: z.boolean(),
  reason: z.string().nullable(),
  bots: z.array(botSchema),
  threadBindings: z.array(botBindingSchema),
  personalProjectId: z.string().nullable(),
  projectOwners: z.array(botProjectOwnerSchema),
});
export type BotsListResult = z.infer<typeof botsListOutputSchema>;

export const cursorSidebarRpcContract = defineRpcContract({
  botsList: {
    input: z.object({}),
    output: botsListOutputSchema,
  },
  botsAvatars: {
    // bots-sidebar renders its own avatars to static SVG; this plugin only shows them.
    input: z.object({ size: z.number().int().min(12).max(96) }),
    output: z.object({ avatars: z.record(z.string(), z.object({ idle: z.string(), working: z.string() })) }),
  },
  botsConversationCreate: {
    // The request is bots-sidebar's (and the SDK's) NewThreadRequest; it is
    // validated by bots-sidebar, the owner of that contract, not re-declared here.
    input: z.object({
      botId: z.string().trim().min(1),
      request: z.record(z.string(), z.json()),
    }),
    output: z.object({ threadId: z.string() }),
  },
  botsDeskStatus: {
    input: z.object({}),
    output: z.object({ available: z.boolean(), bots: z.array(deskStatusSchema) }),
  },
  botsDeskReplace: {
    // bots-sidebar validates the request and replaces the desks one bot at a time.
    input: z.object({
      botIds: z.array(z.string().min(1)).min(1).max(20),
      desk: deskModelSchema.nullable().optional(),
      until: z.string().min(1).nullable().optional(),
    }),
    output: z.object({ results: z.array(deskReplaceResultSchema) }),
  },
  discordChannels: {
    input: z.object({ threadIds: z.array(z.string().min(1)).max(200) }),
    output: z.object({ channels: z.record(z.string(), z.string()) }),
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
  primaryHost: {
    input: z.object({}),
    output: z.object({ hostId: z.string().nullable() }),
  },
  createNativeProject: {
    input: z.object({
      hostId: z.string().trim().min(1),
      path: z.string().trim().min(1),
    }),
    output: z.object({ id: z.string(), name: z.string() }),
  },
  deleteNativeProject: {
    input: z.object({ projectId: z.string().trim().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  listHosts: {
    input: z.object({}),
    output: z.object({
      hosts: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
    }),
  },
  pickFolder: {
    input: z.object({ hostId: z.string().trim().min(1) }),
    output: z.object({ path: z.string().nullable() }),
  },
  listProjectIcons: {
    input: z.object({}),
    output: z.object({ icons: z.array(projectIconRowSchema) }),
  },
  setProjectIcon: {
    input: z.object({
      projectId: z.string().trim().min(1),
      icon: z.string().trim().min(1).max(100).nullable(),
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
    input: z.object({
      projectId: z.string().trim().min(1),
      taskId: z.string().trim().min(1),
      answer: decisionAnswerSchema,
    }),
    output: answerResultSchema,
  },
  closeDecisionAnsweredElsewhere: {
    // Close a decision already answered in a conversation; nobody is sent anything.
    input: z.object({
      projectId: z.string().trim().min(1),
      taskId: z.string().trim().min(1),
      note: z.string().max(4000),
    }),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
  retryDecisionDelivery: {
    // Send a recorded answer to its asking thread again.
    input: z.object({ projectId: z.string().trim().min(1), taskId: z.string().trim().min(1) }),
    output: answerResultSchema,
  },
  acknowledgeDecisionDelivery: {
    // Leave an answer undelivered on purpose.
    input: z.object({ projectId: z.string().trim().min(1), taskId: z.string().trim().min(1) }),
    output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
  },
});

export const THREAD_ORDER_CHANNEL = "thread-order";
export const PROJECT_ICON_CHANNEL = "project-icon";
export const SIDEBAR_VIEW_CHANNEL = "sidebar-view";
export const THREAD_SECTIONS_CHANNEL = "thread-sections";

const inflightProjects = new Map<string, Promise<{ id: string; name: string }>>();

export default function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  const readThreadRuns = createThreadRunReader(bb.sdk);
  const decisions = createDecisionsBridge(bb.sdk);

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

  async function ensureNativeProject(hostId: string, path: string): Promise<{ id: string; name: string }> {
    const normalized = normalizeDirectoryPath(path);
    const key = `${hostId}\u0000${normalized}`;
    const pending = inflightProjects.get(key);
    if (pending) return pending;
    const promise = (async () => {
      const projects = await bb.sdk.projects.list();
      for (const project of projects) {
        const match = project.sources?.some(
          (source) =>
            source.type === "local_path" &&
            source.hostId === hostId &&
            normalizeDirectoryPath(source.path) === normalized,
        );
        if (match) return { id: project.id, name: project.name };
      }
      const name = derivedProjectName(normalized);
      const created = await bb.sdk.projects.create({
        name,
        source: { hostId, type: "local_path", path: normalized },
      });
      return { id: created.id, name: created.name };
    })().finally(() => {
      inflightProjects.delete(key);
    });
    inflightProjects.set(key, promise);
    return promise;
  }

  bb.rpc.register(cursorSidebarRpcContract, {
    async botsAvatars({ size }) {
      try {
        const upstream = await bb.sdk.plugins.callRpc({
          pluginId: BOTS_PLUGIN_ID,
          method: "bot_avatar_markup",
          input: { size },
          outputSchema: z.object({
            avatars: z.array(z.object({ botId: z.string(), idle: z.string(), working: z.string() })),
          }),
        });
        return { avatars: Object.fromEntries(upstream.avatars.map((a) => [a.botId, { idle: a.idle, working: a.working }])) };
      } catch {
        // An older bots-sidebar without avatar markup: the tab falls back to initials.
        return { avatars: {} };
      }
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
          personalProjectId: upstream.personalProjectId ?? null,
          projectOwners: upstream.projectOwners ?? [],
        };
      } catch (cause) {
        // Not installed, disabled, or failing: the tab shows its empty state.
        return {
          available: false,
          reason: cause instanceof Error ? cause.message : String(cause),
          bots: [],
          threadBindings: [],
          personalProjectId: null,
          projectOwners: [],
        };
      }
    },
    async botsConversationCreate({ botId, request }) {
      return bb.sdk.plugins.callRpc({
        pluginId: BOTS_PLUGIN_ID,
        method: "conversation_create",
        input: { botId, request },
        outputSchema: z.object({ threadId: z.string().min(1) }),
      });
    },
    async botsDeskStatus() {
      try {
        const upstream = await bb.sdk.plugins.callRpc({
          pluginId: BOTS_PLUGIN_ID,
          method: "desk_status",
          input: null,
          outputSchema: z.object({ bots: z.array(deskStatusSchema) }),
        });
        return { available: true, bots: upstream.bots };
      } catch {
        // An older bots-sidebar without desks: rows fall back to their saved desk settings.
        return { available: false, bots: [] };
      }
    },
    async botsDeskReplace(input) {
      return bb.sdk.plugins.callRpc({
        pluginId: BOTS_PLUGIN_ID,
        method: "desk_replace",
        input,
        outputSchema: z.object({ results: z.array(deskReplaceResultSchema) }),
      });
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
    async primaryHost() {
      const config = await bb.sdk.system.config();
      return { hostId: config.primaryHostId };
    },
    async createNativeProject({ hostId, path }) {
      return ensureNativeProject(hostId, path);
    },
    async deleteNativeProject({ projectId }) {
      await bb.sdk.projects.delete({ projectId });
      db.prepare(`DELETE FROM project_icon WHERE project_id = ?`).run(projectId);
      return { ok: true as const };
    },
    async listHosts() {
      const hosts = await bb.sdk.hosts.list();
      return {
        hosts: hosts.map((host) => ({ id: host.id, name: host.name, status: host.status })),
      };
    },
    async pickFolder({ hostId }) {
      const config = await bb.sdk.system.config();
      if (config.primaryHostId !== hostId) {
        throw new Error(
          "Only this machine can open its folder picker. Type the path for a remote host.",
        );
      }
      const result = await bb.sdk.hosts.pickFolder({ hostId, clientHostId: hostId });
      return { path: result.path };
    },
    listProjectIcons() {
      return { icons: readIcons() };
    },
    setProjectIcon({ projectId, icon }) {
      writeIcon(projectId, icon);
      bb.realtime.publish(PROJECT_ICON_CHANNEL, { projectId });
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
    retryDecisionDelivery(input) {
      return decisions.retryDelivery(input);
    },
    acknowledgeDecisionDelivery(input) {
      return decisions.acknowledgeDelivery(input);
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
