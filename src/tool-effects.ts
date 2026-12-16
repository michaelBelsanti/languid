// What each tool does outside the conversation (src/eval-guard.ts: evals are just evals). An eval run (a trial, a
// held-out eval run, a replay) runs a tool for real only when it has no side effects (`none`) or writes only into
// the run's own scratch copy of the agent (`scratch`); every other tool answers with a stub (src/tool-stubs.ts) and
// never runs. A tool with no entry here (a computer's tools, an MCP server's, one added later) counts as `external`.
// test/eval-safety.test.ts fails when a built-in tool has no entry.

export type SideEffects = 'none' | 'scratch' | 'external'

export const TOOL_EFFECTS: Readonly<Record<string, SideEffects>> = {
  // Reads.
  block_read: 'none',
  discord_channels: 'none',
  account_apps: 'none',
  account_records: 'none',
  account_record: 'none',
  web_search: 'none',
  web_fetch: 'none',
  feedback_inbox: 'none',
  ops_log: 'none',
  product_analytics: 'none',
  load_tools: 'none',
  group_read: 'none',
  colibri: 'none',
  dismiss: 'none',
  // Scripts: queries run; in an eval run every write but the agent's own records answers as if done (codemode.ts evalWriteAllowed).
  xrpc: 'scratch',
  // The agent's own memory and tasks: in a trial, its scratch copy.
  memory: 'scratch',
  memory_search: 'none',
  memory_query: 'none',
  block_append: 'scratch',
  block_replace: 'scratch',
  block_rewrite: 'scratch',
  block_create: 'scratch',
  block_pin: 'scratch',
  task: 'scratch',
  // Everything that reaches people, other agents, the owner's account or Languid itself.
  send_message: 'external',
  wait_for_owner: 'external',
  account_write: 'external',
  account_undo: 'external',
  tile_publish: 'external',
  notify: 'external',
  feedback: 'external',
  feedback_triage: 'external',
  ops_issue: 'external',
  eval_propose: 'external',
  feedback_share: 'external',
  message_agent: 'external',
  group_post: 'external',
  group_task: 'external',
  group_progress: 'external',
  group_ask: 'external',
  group_notes: 'external',
  colibri_send: 'external',
  // Mints a delegation token with the agent's real sign-in, and reads other people's hosts: never in an eval.
  space_read: 'external',
  // Mints a delegation token too; and a message to someone's inbox.
  inbox_read: 'external',
  dm_send: 'external',
  job_stop: 'external',
  rex_run: 'external',
  // A computer's tools act on the owner's real machine (even a read reaches outside the run): never in an eval.
  read: 'external',
  bash: 'external',
  edit: 'external',
  write: 'external',
  grep: 'external',
  find: 'external',
  ls: 'external',
  desktop_screenshot: 'external',
  desktop_windows: 'external',
  desktop_open_app: 'external',
  desktop_click: 'external',
  desktop_type: 'external',
  desktop_key: 'external',
  desktop_scroll: 'external',
}

/** A computer's file and shell tools: they run in an eval only on a confined workspace (factory.ts). */
export const COMPUTER_TOOLS: ReadonlySet<string> = new Set(['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'])

/** A tool's side effects: its entry, or `external` for one with none. */
export const effectsOf = (tool: string): SideEffects => TOOL_EFFECTS[tool] ?? 'external'

/** Whether an eval run may run this tool for real. */
export const runsInEval = (tool: string) => effectsOf(tool) !== 'external'
