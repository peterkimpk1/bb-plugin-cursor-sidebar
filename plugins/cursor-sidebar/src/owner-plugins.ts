/**
 * The other plugins this sidebar reads through its own server, by id. Each is
 * optional: when one is missing, disabled or failing, the feature it backs
 * stays out of the way (no Inbox, no Discord mark, no bot name, no task
 * results) and the rest of the sidebar is unchanged.
 *
 * Values only, so frontend modules can import them without pulling the
 * backend into `app.js` (see `channels.ts`).
 */

/** Decisions and approvals waiting on you, and answers their asker was not told. */
export const OPSDESK_PLUGIN_ID = "opsdesk";

/** The Discord channel a run was started from. */
export const DISCORD_PLUGIN_ID = "discord-notifications";

/** Which bot owns a thread. */
export const BOTS_PLUGIN_ID = "bots-sidebar";

/** BB Tasks, for Find's task results. */
export const TASKS_PLUGIN_ID = "tasks";

/** BB's GitHub PR Status, which merges a pull request the Inbox lists under Merge. */
export const GITHUB_PR_STATUS_PLUGIN_ID = "bb--github-pr-status";
