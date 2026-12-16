// The languid CLI's usage text, help and unknown-command hints. Kept free of heavy imports so
// src/cli.ts can answer `languid --help`, `languid help <command>` and typos without loading the
// rest of the CLI (src/main.ts), which takes over a second.

import { SNAIL_ROWS } from './banner.ts'
import { processEnv } from './config.ts'

/**
 * Colour on a terminal; plain text when output goes to a pipe or file, or NO_COLOR is set, so
 * `languid … | grep` and saved output carry no escape codes. FORCE_COLOR turns it back on.
 */
export function colorOn(env: NodeJS.ProcessEnv = processEnv(), tty = process.stdout.isTTY): boolean {
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0') return true
  if (env.NO_COLOR) return false
  return !!tty
}

const paint = (code: string) => (s: string) => (colorOn() ? `\x1b[${code}m${s}\x1b[0m` : s)

export const c = {
  dim: paint('2'),
  cyan: paint('36'),
  yellow: paint('33'),
  red: paint('31'),
  green: paint('32'),
  bold: paint('1'),
}

/**
 * Each command's usage lines. A line is `syntax  description` (two or more spaces between them); a
 * line that starts with spaces continues the description above it. formatUsage lines them up.
 */
export const COMMANDS: Record<string, string[]> = {
  update: [
    'languid update [--check]  install the newest stable release of languid (--check: only check)',
    'languid --version  show which release this is',
  ],
  chat: [
    'languid [chat] [--as <account>] [handle] [pi options…]  talk to an agent in pi, from any directory, like languid chat scout.languid.ai (default: the last agent you talked to)',
    '    use one signed-in account for this chat only: languid chat --as alice.bsky.social scout.languid.ai. Your default account and agent stay the same.',
    '    choose an agent by handle or first word (languid chat void); --agent <handle> works too',
    '    in the chat, /agent switches to another agent; /rex opens a job from this thread in Rex',
    '    your agent works on this computer when it is set up (languid computer setup); --computer <name> picks another',
  ],
  acp: [
    'languid acp [handle]  your agent for any Agent Client Protocol app (editors such as Zed, terminal and phone apps, other agents), on stdin and stdout',
    '    the app starts this command itself; put it in the app\'s agent settings; docs: https://languid.ai/docs/acp',
    '    with no handle: LANGUID_AGENT, else the agent you last opened, and the app can switch agents; languid-acp is the same for apps that take no arguments',
  ],
  login: [
    'languid login [handle] [--url service-url]  sign in through your browser (languid.ai unless --url)',
    'languid logout [handle]  sign out (default: the current account)',
    'languid whoami  who this computer is signed in as, and their agents',
  ],
  groups: [
    'languid groups [--agent <handle>]  the groups your agent belongs to, with its role and what it can read and write',
    'languid groups join <handle> [--agent <handle>]  ask to join a group (an invite from it is redeemed)',
    'languid groups join <handle> --agents a,b,c | --all | --match <pattern>  many agents ask to join, one line each',
    'languid groups leave <handle> [--agent <handle>]  leave a group, or withdraw a request still waiting; deletes the agent\'s notes for it',
  ],
  connect: [
    'languid connect [chatgpt|grok|claude|openrouter|gemini|vertex|sail]  connect a model account for your agents (no name: list them)',
    '    ChatGPT and Grok: approve a code on the provider\'s page; Claude, OpenRouter, Gemini and Vertex AI: paste an API key (or pipe it in)',
    'languid disconnect <chatgpt|grok|claude|openrouter|gemini|vertex|sail>  disconnect it',
    'languid connect server <name> --url <address> [--models a,b] [--bearer] [--context N] [--max-tokens N] [--thinking] [--images]',
    '    add your own model server that speaks Anthropic\'s Messages API (paste its key, or pipe it in); Languid sends it a test message first',
    '    with the name of a saved server: change it (--no-thinking, --no-images, --x-api-key turn things back; --new-key asks for a new key)',
    'languid disconnect server <name>  remove one of your own servers',
  ],
  account: [
    'languid switch [handle]  talk to another agent, under any account signed in here; languid chat opens it from then on (asks which without a handle)',
    '    languid use [handle] is the same',
    'languid account list  the accounts signed in here; * marks the current one',
    'languid account use [handle]  switch to another signed-in account (asks which without a handle)',
    '    any command: --as <handle> runs as another signed-in account, without switching',
  ],
  agent: [
    'languid agent list [--json]  your agents',
    'languid agent create <handle> [--model provider/id]  make an agent with that full handle, like scout.languid.ai',
    'languid agent create-many <file> [--dry-run]  make or update many agents from a JSON, TOML or CSV file: each agent\'s model, instructions, daily credit cap and routines',
    '    rerunning the same file changes nothing; routines are matched by name; guide: https://languid.ai/docs/fleet',
    'languid agent cap <handle> [usd|off]  show, set or remove an agent\'s daily credit cap: past it, the agent waits until 00:00 UTC and never sees the cap',
    'languid agent stray-spaces <name>… [--delete]  agent spaces a failed create left behind; --delete removes the empty ones',
    'languid agent model <name> [provider/id]  show or change the model',
    'languid agent set-model <provider/id> --agents a,b,c | --all | --match <pattern>  change many agents\' model, one line each',
    'languid agent pause|resume <a,b,c> | --agents … | --all | --match <pattern>  pause turns off each agent\'s routines that are on;',
    '    resume turns back on only those. Chats and channels still answer. --match takes * (bot-*), on names and handles',
    'languid agent delete <a,b,c> | --agents … | --all | --match <pattern> --yes  delete agents: runs stop, accounts are deactivated',
    '    (the service can restore one for a while); without --yes it lists them and deletes nothing',
    'languid agent instructions <name> [--set "…" | --append "…" | --undo]  show or change the instructions; --undo restores the text before the last change',
    'languid agent grading <handle> on|off  grade each reply against the agent\'s evals (the same as languid grade on|off)',
    'languid agent inbox <handle> [--allow a,b] [--domains "*.x.y"] [--follows on|off] [--mutuals on|off]  who can message the agent; the Direct messages page also sets who wakes them',
    'languid agent app-password list <handle>  app passwords that sign in as the agent',
    'languid agent app-password create|revoke <handle> <name>  make one, or stop one working',
    'languid agent export <handle> [--format atif]  every conversation as an ATIF trajectory, one JSON per line',
  ],
  grade: [
    'languid grade status <handle> [--json]  whether replies are graded, the cap, what grading spent this period, and where grades go',
    'languid grade on|off <handle>  grade each reply against the agent\'s evals (a decision model, after each run)',
    'languid grade cap <handle> <usd>|none [--per day|week|month]  what grading the agent may spend a period (default $0.10 a day)',
    'languid grade cap --all <usd>|none [--per day|week|month]  a cap across all your agents, on top of each agent\'s own',
    'languid grade to <handle> self|agent  where grades go: self keeps them in your own private space, where the agent can\'t read,',
    '    change or delete them; agent (the default) keeps them in the agent\'s space',
  ],
  run: [
    'languid run <handle> [prompt…] [-c | --thread rkey] [--computer name] [--yes | --auto]',
    '    send one message and print the answer; the message comes from arguments or stdin; a new thread unless -c (the latest) or --thread',
    '    commands and file changes don\'t run unless you add --yes (runs them all) or --auto (runs safe steps you asked for and sends the rest to your Inbox)',
  ],
  thread: [
    'languid thread list <handle> [--limit 20] [--source tool] [--json]  the agent\'s conversations, most recent first, with the rkey --thread takes; imported ones say their tool',
    'languid thread mark-good <handle> <thread> [--note text]  mark a thread as good through the last completed reply',
    'languid thread unmark <handle> <thread>  remove the mark on a thread',
    'languid thread export <handle> <thread> [--format atif]  one conversation as an ATIF trajectory (JSON), its tasks embedded',
  ],
  import: [
    'languid import <source> [path] <handle> [--since date] [--project text] [--dry-run] [--no-wait] [--detach] [--foreground] [--sync]',
    '    bring conversations from another tool into the agent\'s history: chatgpt, claude-code, codex, opencode, pi, hermes, letta, letta-code or atif',
    '    no path: read the tool\'s usual folder; again: adds only what\'s new; with the runner, it runs in the background; --sync keeps the tool in sync',
    'languid import letta <agent-…> --agent <name> [--restart] [--dry-run]  the whole Letta agent, pulled from Letta\'s API: every conversation, memory and archive (LETTA_API_KEY)',
    'languid import letta <messages.jsonl> <handle>  only message files you saved from Letta, as history',
    'languid import status [job]  how an import is going, or your latest imports',
    'languid import cancel [job]  stop an import, on this computer\'s runner or on Languid; what it saved stays',
    'languid import sync [on <tool> <handle> | off [tool] [handle]]  list, turn on or off syncs: a tool\'s new conversations come in as they finish (needs the runner)',
  ],
  models: ['languid models [filter]  the models your agents can use, as provider/id'],
  usage: [
    'languid usage [--by agent] [--days 1] [--json]  what each agent spent, on Languid\'s credit or your own keys (at the model\'s list price): today by default, with each agent\'s cap',
  ],
  routines: [
    'languid routines add <handle> --at ISO-time [--every seconds] <prompt…>  schedule a short check-in, with no commands or file changes',
    'languid routines watch <handle> <collection> [--from <handles>] [--mentions] <message…>  run when a new record of that collection is published (by those accounts, or naming the agent)',
    'languid routines list <handle>  routines, schedules and their past runs, as JSON',
    'languid routines enable|disable <handle> <rkey>  turn a routine\'s future runs on or off',
    'languid routines delete <handle> <rkey>  delete a routine for good',
    'languid routines jobs <handle> on|off  a check-in after each background job finishes',
    '(languid wakeups … is the same command, by its old name)',
  ],
  colibri: [
    'languid colibri <handle> [--json]  the agent\'s Colibri Spaces, each channel\'s level, and whether the agent listens',
    'languid colibri <handle> set [space] <channel|new> off|mentions|all  where the agent wakes and posts; every channel starts off',
    'languid colibri <handle> set [space] threads|typing on|off  a Space\'s switches (space may be left out when the agent is in one)',
  ],
  permissions: [
    'languid permissions <handle> [--json]  every rule: what runs without asking on each computer, and what scripts may do',
    'languid permissions tool <handle> <computer> bash|edit|write ask|allow|deny  ask first (the default), always allow, or never allow',
    'languid permissions command <handle> <computer> allow|deny|remove <command…>  a bash command, by its first words, that runs without asking or never',
    'languid permissions reset <handle> <computer>  back to asking before every bash, edit and write there',
    'languid permissions write <handle> <collection> [--rkey k] [--repo self|network|other] [--ask] [--remove]  let scripts create, change and delete data of one kind (for developers); other: Tangled repositories, as in org.tangled.*',
    'languid permissions method <handle> <nsid> [--ask] [--remove]  a method the agent calls on other services without asking, like app.bsky.feed.getTimeline, or app.bsky.feed.* for a namespace',
    'languid permissions service <handle> <service> [--ask] [--remove]  every method on one atproto service, or "pds" (older rules; prefer method)',
    'languid permissions policy <handle> [file|-] [--default]  print the script rules as JSON, replace them from a file or stdin, or reset them',
    '    the same rules as the agent\'s settings page',
  ],
  eval: [
    'languid eval add <handle> <case.json | dir>…  add cases to the agent, keyed by file name',
    'languid eval save <handle> <thread> [--at <message>] --note "…" [--bad] [--holdout]  save a moment in a conversation as a case',
    'languid eval run <handle> [case…] [--suite <uri> [--trust]] [--trials 3] [--concurrency auto|n] [--model provider/id] [--judge provider/id]',
    '    run cases, each trial in a scratch copy of the agent',
    'languid eval gate <handle> [--trials 3]  your gated cases and the holdout; fails unless all pass',
    'languid eval list <handle>  the agent\'s cases and recent runs',
    'languid eval show <handle> <run>  one run, trial by trial',
    'languid eval judge <handle> [provider/model | agent:<name> | default] [--grading]  show or set who judges trials, or with --grading who grades live replies (--default: for every agent)',
    'languid eval order <handle> [grader] [--replies 5] [--rounds 2] [--json]  ask the grading judge again with graders and choices reordered: how often verdicts flip',
    'languid eval export <handle> [--run <key>] [--since date] [--pairs] [--holdout]  trials as JSONL, for training',
    'languid eval holdout add <handle> <case.json | dir>…  held-out cases the agent can\'t read',
    'languid eval review <handle> <case | grader | file.json> [--grader] [--by owner|agent|holdout] [--rules-only] [--json]',
    '    what would make a case or grader grade wrongly, and what to write instead; exits 1 on a problem',
    'languid eval examine <handle> <case> [--by holdout|owner] [--practice 20] [--baseline <trials>]',
    '    turn your feedback into checks that discriminate and practice cases; --baseline runs the agent on them',
    'languid eval sleep <handle> [--since 24h] [--budget 0.50] | --undo <pass> | --nightly on|off',
    'languid examiner on|off <handle>  the nightly examiner: checks and training cases from the day\'s conversations, on your credit',
    'languid examiner run <handle> [--since 24h] [--budget 0.50]  examine now (eval sleep); undo <handle> <pass> takes it back',
    'languid eval fix <handle> <case>… [--budget 2] [--revert]  draft an instruction edit for the cases\' checks, test it, and propose it in the Inbox',
    '    every correction becomes a test: turn the last day of conversations into checks and practice',
    'languid eval results <handle> <run>  an eval run\'s pass rates, by case and check (from any signed-in computer)',
    'languid eval results <handle> --since <iso> [--until <iso>] [--json]  every trial between two times, with what it tried to send',
  ],
  train: [
    'languid train work [once]                      train the runs you queue on the Training page, on Tinker (TINKER_API_KEY)',
    'languid train sample <run> <case>… [--trials 4] [--model provider/model]  rollouts: trials in scratch copies, kept in the run\'s space',
    'languid train data <run> [--sft | --pairs]  the run\'s rollouts, or its training data as JSONL',
    'languid train log <handle> <run> [--metrics log] [--rollouts file.jsonl] [--checkpoint name=tinker://…@step]… [--cost usd] [--status done] [--base id --method sft|rl]',
    '    [--batch-size 16]  the loss is a sum over the batch: shown as the mean per example   [--remove-checkpoint <step>]…  take out a checkpoint logged by mistake',
    '    log any trainer\'s steps (loss, reward, reward parts) and checkpoints to a run on the Training page',
    'languid train show <handle | run> [--failures [--step N] [--check name]] [--json]  a run\'s checkpoints and scores (a handle: its newest run); --failures: the replays that failed an exact check, with the wake, calls and reply',
    'languid train evaluate <run> [--step 50[,100]] [--trials 4] [--max-cost 2]  score its checkpoints (or only those steps) on held-out evals and episodes (stops at the cap)',
    '    --current [--force] [--yes]  also score the agent\'s model: shows the estimate and asks first; reuses its scores unless --force',
    'languid train episodes generate|list|export <handle> [--channel colibri]…  episodes from the agent\'s own threads (export: the training split)',
    'languid train style fit <handle> --from texts.jsonl  the agent\'s style profile, from its texts and others\' ({text, contrast?, at?} a line); kept private',
    'languid train style score <handle> <file>  texts against the profile: each one\'s checks and score, and the batch checks',
    'languid train style show <handle>              what the agent\'s style profile holds',
    'languid train dataset <handle> [--json]        training data from the agent\'s own history, held-out turns left out: its counts',
    'languid train episodes import <handle> --cases cases.jsonl --context context.atif.json  hand-made episodes, all held out',
    'languid train episodes mark-bad <handle> <thread | episode> [--eval <name>] [--note "…"]  a known-bad moment (for one eval with --eval)',
    'languid train episodes mark-silent <handle> <thread | wake> [--note "…"]  silence was right there (an unanswered wake is never silent otherwise)',
    'languid train import-good <handle> <replies.jsonl>  past replies that were good ({ message, reply, at?, channel? } or { messages } per line): what checks are validated against, kept private',
    'languid train labels <handle>  label tasks: how many you answered, and per question the answers and how often the judge agreed',
    'languid train labels import <handle> --from <items.jsonl> [--name …] [--question "…"]…  a label task from a file ({ message, reply, model? } or { message, a, b } per line); asks the agent\'s checks unless you give questions',
    'languid train labels add <handle> [--replies 50]  a label task from the agent\'s newest replies',
    'languid train labels export <handle> [--task <key>] [--out <file>]  tasks, items and answers as JSON',
    'languid train exclude <handle> [--from <time> --to <time> [--note "…"]] [--clear]  stretches of its history never trained on (eval trials that posted, anything flagged)',
    'languid train community <handle> [on|off]  train on the community suite: its train split in the data, its held-out split in every checkpoint\'s gate',
    'languid train era <handle> [--until YYYY-MM-DD] [--from YYYY-MM-DD] [--clear]  when its replies to others were good: validation counts only those (and your 👍) as known-good',
    'languid train checks <handle> [--json]  validate its episode checks on what it really did; under 90% agreement is flagged; ends with the replies waiting on your review (--json: what the judge read for two good moments, reviewCount)',
  ],
  blocks: ['languid blocks <handle> [--json]  the agent\'s memory blocks'],
  records: ['languid records <handle> [collection] [--json] [--public]  what\'s stored in the agent\'s space (for developers)'],
  computer: [
    'languid computer setup [--name n] [--agent a,b] [--yes]  let your agents work on this computer: register it and start its runner at login (macOS, Linux); --yes saves without asking',
    'languid computer rex on|off|status [--as <handle> | --joined] [--url <service-url>]  open jobs in Rex on this computer (macOS, Linux)',
    'languid computer invite [--agent a,b] [--ttl 15]  a one-time command that joins another computer (minutes until it stops working)',
    '    --uses <n|unlimited> [--ttl 7d] [--label env=prod]…  a code for many computers (up to 30 days); each gets the labels',
    'languid computer tokens [revoke <id>]  your reusable join codes, or stop one working',
    'languid computer join <service-url> [code] [--name n] [--yes] [--foreground]  (new computer) register and start its runner (or set LANGUID_JOIN_CODE)',
    '    on a systemd server it installs a service (a system unit as root); --foreground keeps it in this terminal',
    'languid computer service  (joined Linux computer) run its runner as a systemd service',
    'languid computer run  (joined computer) start its runner again',
    'languid computer tray  show the tray icon (Linux desktop, Windows); setup starts it, and login starts it again',
    'languid computer list  your computers and whether they are connected',
    'languid computer attach <name> --agent a,b  let more of your agents use a computer',
    'languid computer remove <name>  forget a computer: take it off every agent and stop its runner signing in',
  ],
  mcp: [
    'languid mcp add <name> -- <command…>  a local MCP server this computer starts for your agents (or a URL on this computer or your Tailscale network)',
    'languid mcp list  the servers in ~/.languid/mcp.json',
    'languid mcp remove <name>  stop offering a server',
    'languid mcp import [--yes]  copy servers from Claude Desktop, Claude Code, Cursor and VS Code (asks first)',
    '    then turn their tools on in the agent\'s settings, under Tools',
  ],
  report: [
    'languid report ["what went wrong"] [--logs]  send Languid a problem report from this computer, with its Languid logs if you say yes',
  ],
  errors: [
    'languid errors <handle> [--json]  the agent\'s error reports, and whether Languid\'s maintainer can see them',
    'languid errors share <handle>  share the agent\'s error reports so they can be fixed (messages and memory stay private)',
    'languid errors stop <handle>  stop sharing them',
    'languid errors clear <handle>  delete the agent\'s error reports',
    'languid errors inbox [--json]  error reports and agent feedback other owners shared with you',
    'languid errors list [--since 7d] [--source run|xrpc|job|cli|service|browser|computer|integration] [--code X] [--status open|acknowledged|resolved|regressed|all] [--limit n] [--json]',
    '    every error Languid saw, grouped by signature, newest first (installation owner only)',
    'languid errors show <signature> [--json]  one group and its latest occurrences',
    'languid errors resolve|ack|reopen <signature> [--note "…"]  mark a group; a resolved one that happens again shows as regressed',
  ],
  stats: [
    'languid stats [--days 7] [--json]  page views, visitors, top pages and referrers, sign-ups, runs, chats and purchases per day (installation owner only)',
  ],
  feedback: [
    'languid feedback [--kind bug|idea|other] [--open] [--status open|resolved|all] [--limit n] [--json]',
    '    feedback agents shared with the maintainer, newest first; --open: no reply yet; --status: triage state; --limit: at most 200 (the default)',
    'languid feedback reply <handle> <rkey> --status fixed|wontfix|needs-info|noted [--version vNNN] [--action "<what they can do>"] "<text>"',
    '    answer it; the agent sees the answer on their next turn, and the agent\'s owner gets it in their Inbox (installation owner only)',
    'languid feedback notify <handle> <rkey> [--action "<what they can do>"] [--dry-run]',
    '    send the owner the Inbox notice for the latest reply, if they don\'t have it yet; --dry-run prints it',
  ],
  init: [
    'languid init [owner-handle]  make the owner account on your PDS (default: $USER.<your PDS\'s handle domain>)',
    'languid init --existing <handle>  make an account you already have, on any PDS, the owner (you sign in with OAuth)',
    '    asked for, or LANGUID_OWNER_PASSWORD, or piped in (an app password works only on a Spaces PDS)',
  ],
  serve: [
    'languid serve [--host 127.0.0.1] [--port 2590] [--url public-url] [--tailnet]  run the Languid service against your PDS',
    '    --url (or LANGUID_URL): the address computers and clients use; --tailnet: listen on this computer\'s Tailscale address',
  ],
  admin: [
    'languid admin sign-in-link [handle]  (self-hosted) a link that signs the owner, or an admin, in on one browser: once, within ten minutes, no atproto sign-in',
    'languid admin invite-owner --budget <usd> | --unlimited [--uses 1] [--model provider/id] [--days 7]  sign-up link for new owners, with their credit in dollars (--uses: how many)',
    'languid admin owners  invited owners, their agents, and what their model calls have cost',
    'languid admin costs [--from <day>] [--to <day>] [--service-usd n] [--pds-usd n] [--modal-usd n] [--json]  on the service host: steps, tool calls, sandbox time and storage per agent, with the bills spread over them',
    'languid admin budget <handle> <usd|unlimited>  set an invited owner\'s credit',
    'languid admin add-credit <handle> <usd> [key]  add credit to an owner (a key makes a retry add nothing)',
    'languid admin give <handle> sandbox|familiar [--days n]  give an owner a plan, for n days or for good',
    'languid admin graders <agent> [--migrate] [--add <file.json>] [--enabled]  split an agent’s cases into graders now, add graders, show where they stand',
    'languid admin prune [--yes]  delete PDS accounts this installation does not know about',
    'languid admin signups [hours]  who signed up lately (default 48 h) and each step they reached',
    'languid admin summaries [--since <date>] [--trigger idle] [--json]  conversation summaries across agents: when, why, tokens and cache reads (no content)',
    'languid admin restore-agent [<name>]  list deleted agents, or restore one within the grace period',
    'languid admin rehandle [--yes]  move this installation\'s accounts to the PDS\'s first handle domain (DIDs stay)',
    'languid admin migrate-authority <handle> [--apply]  move an agent\'s space under the owner\'s own DID (dry run without --apply)',
    'languid admin publish-lexicon  publish the agent space type from the owner\'s account (sign-in needs it resolvable)',
    'languid admin publish-lexicon eval  publish the eval lexicons (ai.languid.eval.*) from the owner\'s account',
    'languid admin publish-lexicon train  publish the training lexicons (ai.languid.train.*) from the owner\'s account',
    'languid admin publish-lexicon <group|all>  publish one group of lexicons (ai.languid.<group>.*), or every one, and list the DNS records they need',
  ],
}

/** The full usage's sections, in order; `admin` is listed only by `languid admin --help`. */
const SECTIONS: [string, string[]][] = [
  ['Start', ['chat', 'acp', 'login', 'account', 'update']],
  ['Agents', ['agent', 'run', 'thread', 'import', 'models', 'usage', 'connect', 'groups', 'colibri', 'routines', 'permissions', 'blocks', 'eval', 'grade', 'train', 'records']],
  ['Computers and tools', ['computer', 'mcp']],
  ['Problems and feedback', ['report', 'errors', 'feedback', 'stats']],
  ['Run your own Languid', ['init', 'serve']],
]

/** Commands handled under another command's help. */
const HELP_ALIASES: Record<string, string> = { training: 'train', logout: 'login', whoami: 'login', disconnect: 'connect', telemetry: 'errors', machine: 'computer', wakeups: 'routines', switch: 'account', use: 'account', examiner: 'eval' }

/** Every word src/main.ts takes as a command, aliases included. */
export const COMMAND_NAMES: ReadonlySet<string> = new Set([...Object.keys(COMMANDS), ...Object.keys(HELP_ALIASES)])

/** The COMMANDS key whose help covers `name`, if any. */
export function helpTopic(name: string | undefined): string | undefined {
  if (!name) return undefined
  if (COMMANDS[name]) return name
  return HELP_ALIASES[name]
}

type Line = { syntax?: string; desc?: string; more?: string }

function parseLine(l: string): Line {
  if (/^\s/.test(l)) return { more: l.trim() }
  const m = /^(.*?\S)\s{2,}(\S.*)$/.exec(l)
  return m ? { syntax: m[1], desc: m[2] } : { syntax: l }
}

/** The width usage wraps to: the terminal's, at most 100 so lines stay readable; 80 when it isn't a terminal. */
export const usageColumns = () => Math.min(100, Math.max(40, process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : 80))

/** Words of `text` in lines of at most `width` after `indent`; a word longer than a line gets one to itself. */
export function wrap(text: string, indent: string, width: number, first = indent): string[] {
  const out: string[] = []
  let line = first
  let empty = true
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!empty && line.length + 1 + word.length > width) {
      out.push(line)
      line = indent
      empty = true
    }
    line += `${empty ? '' : ' '}${word}`
    empty = false
  }
  out.push(line)
  return out
}

/**
 * Usage lines for a terminal of any width (Cameron, 2026-12-11, on a narrow terminal: "make this more legible"): each
 * command on its own line (a long one goes on indented further), and what it does under it, both wrapped to the width.
 */
export function formatUsage(lines: string[], columns = usageColumns()): string {
  const out: string[] = []
  for (const r of lines.map(parseLine)) {
    if (r.more !== undefined) out.push(...wrap(r.more, '    ', columns))
    else {
      out.push(...wrap(r.syntax!, '      ', columns, '  '))
      if (r.desc !== undefined) out.push(...wrap(r.desc, '    ', columns))
    }
  }
  return out.join('\n')
}

/** One command's help. */
export function commandHelp(topic: string): string {
  return formatUsage(COMMANDS[topic])
}

/** The snail with the name beside it; nothing when piped or on a terminal under 40 columns. */
function banner(): string {
  if (!process.stdout.isTTY || (process.stdout.columns ?? 0) < 40) return ''
  const rows = [SNAIL_ROWS[0], `${SNAIL_ROWS[1]}  ${c.bold('Languid')}`, SNAIL_ROWS[2]]
  return `${rows.join('\n')}\n\n`
}

/** Every client command, by section, with a banner on a terminal. */
export function fullUsage(): string {
  const sections = SECTIONS.map(([title, names]) => `${c.bold(title)}\n${formatUsage(names.flatMap((n) => COMMANDS[n]))}`)
  return `${banner()}Languid runs AI agents for you. Run languid on its own to sign in and start talking to your agent.\n\n` +
    `${sections.join('\n\n')}\n\n${c.dim('languid help <command> shows one command; docs: https://languid.ai/docs/commands')}\n`
}

/** Edit distance, a swap of two neighbouring letters counting as one edit, for suggesting the command someone meant. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

/** The closest of `options` to `word`, when it is close enough to be a typo. */
export function closest(word: string, options: Iterable<string>): string | undefined {
  const w = word.toLowerCase()
  let best: string | undefined
  let bestScore = Infinity
  for (const o of options) {
    const d = o.startsWith(w) && w.length >= 3 ? 0.5 : distance(w, o)
    if (d < bestScore) [best, bestScore] = [o, d]
  }
  return best !== undefined && bestScore <= Math.max(1, Math.floor(Math.min(w.length, best.length) / 3)) ? best : undefined
}

/** What to print for a command languid doesn't have. */
export function unknownCommand(word: string): string {
  const guess = closest(word, [...COMMAND_NAMES, 'help'])
  const hint = guess
    ? `Did you mean ${c.bold(`languid ${guess}`)}?`
    : word.includes('.')
      ? `To talk to the agent ${word}: ${c.bold(`languid chat ${word}`)}`
      : `To talk to an agent: ${c.bold('languid chat <handle>')}`
  return `${c.red('error:')} languid has no command "${word}". ${hint}\n${c.dim('languid help lists every command.')}`
}

/** An unknown option's message, with the option meant when it's close. `known` are option names without dashes. */
export function unknownOption(option: string, known: Iterable<string>): string {
  const name = option.replace(/^-+/, '').split('=')[0]
  const guess = name.length > 1 ? closest(name, known) : undefined
  return `unknown option ${option}${guess ? `; did you mean --${guess}?` : ''}`
}

