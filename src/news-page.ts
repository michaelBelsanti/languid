// What's new (`/whats-new`): the changes an owner would notice, newest first. Add an entry at the top
// of NEWS with the next `n`; the sidebar shows a dot until the owner opens the page again. What they've
// seen lives in a cookie in their own browser, so nothing about it is shared or stored on the host.

import { esc, page, type Page } from './web.ts'

export interface NewsEntry {
  /** Raises by one with each entry: the sidebar's dot shows while the owner's last seen `n` is lower. */
  n: number
  /** The day it shipped, YYYY-MM-DD. */
  date: string
  title: string
  body: string
  /** Where to read more or try it: a docs page (opens in a new tab) or a page in the app. */
  href: string
}

export const NEWS: NewsEntry[] = [
  { n: 81, date: '2026-11-25', title: 'Install on a fresh Windows PC', body: 'The Windows installer no longer stops at “installing its dependencies” on a PC that doesn’t allow PowerShell scripts, which is how Windows comes. When it fetches its own Node, it also puts Node on your PATH, so node and npx work in new terminals.', href: '/docs/windows#2-install-the-cli' },
  { n: 80, date: '2026-11-25', title: 'The Windows installer downloads the right file', body: 'Installing on Windows stopped with “release checksum mismatch”, because the source host sent PowerShell a zip instead of the release. The installer now asks for the release by its exact name. Run the install command again.', href: '/docs/windows#2-install-the-cli' },
  { n: 79, date: '2026-11-25', title: 'Ultrafast GPT-6.2 on your ChatGPT plan', body: 'GPT-6.2 Sol and GPT-6.2 Astra now come in Fast and Ultrafast versions in the model menu, under ChatGPT plan. They answer faster and use up your plan’s limits faster. Ultrafast needs a Pro plan.', href: '/docs/models#chatgpt-plan' },
  { n: 78, date: '2026-11-25', title: 'Skills over MCP', body: 'Your agents read the skills your MCP servers publish when a task needs one. And Claude Code can load a Languid skill that explains how to message your agents.', href: '/docs/tools#skills-from-servers' },
  { n: 77, date: '2026-11-25', title: 'A smoother working spiral', body: 'While your agent works, the spiral on the Stop button turns as a whole, steadily, instead of drawing part of itself and winding back. With reduced motion turned on, it stays still.', href: '/docs/agents#the-chat' },
  { n: 76, date: '2026-11-25', title: 'Your agent leads the sidebar', body: 'Your agent’s card now sits at the top of the sidebar, with Home, Machines, New thread and your threads under it. Notifications, feedback and Settings sit at the foot.', href: '/home' },
  { n: 75, date: '2026-11-24', title: 'Answer questions from MCP servers', body: 'When an MCP server needs something from you mid-call, like a name, a choice or a page to open, the question shows up in your Inbox. Send, decline or dismiss it there, and the result comes back to the chat.', href: '/docs/tools#questions-from-a-server' },
  { n: 74, date: '2026-11-24', title: 'Slow MCP tools run in the background', body: 'When an MCP server runs a tool as a task, your agent carries on with other work. The result arrives in the same chat when the task ends, and your agent picks up from there.', href: '/docs/tools#long-running-tools' },
  { n: 73, date: '2026-11-24', title: 'Clear all notifications', body: 'Clear all on Notifications archives every notification at once. They stay under Archived, and approvals on Home stay as they are.', href: '/notifications' },
  { n: 72, date: '2026-11-24', title: 'Long replies as MCP tasks', body: 'MCP clients that support tasks, like Claude Code, get send_message back at once as a task, and check on your agent’s reply while doing other work. Cancelling the task stops the run.', href: '/docs/mcp#tasks' },
  { n: 71, date: '2026-11-24', title: 'A quicker Computers page', body: 'Computers leads with one command to copy, with join codes and reusable codes as rows under it. What gets saved is one line now, and More opens the full notice. Each computer shows an icon for its system.', href: '/computers' },
  { n: 70, date: '2026-11-24', title: 'Getting to know you', body: 'A few quick questions tell your agents what you want help with, how technical to be and how to check in. Your answers reach every agent you have, steer Home’s suggestions, and you can change them any time in Settings, About you.', href: '/about' },
  { n: 69, date: '2026-11-24', title: 'Send feedback from anywhere', body: 'Tell Languid what works, what breaks and what you’d like. Click the megaphone at the top of a chat, or Send feedback in the sidebar, type and press Enter. You stay on the page you’re on.', href: '/feedback' },
  { n: 68, date: '2026-11-24', title: 'Use your Claude plan through Claude Code', body: 'Your agent can hand work to Claude Code on your own computer, signed in with your own Claude plan. Install it, sign in once, and ask your agent to run claude -p for coding work.', href: '/docs/claude-code' },
  { n: 67, date: '2026-11-24', title: 'Join many computers with one code', body: 'A reusable join code lets many servers join for up to 30 days, as many times as you allow. One line installs Languid and joins, and on a Linux server the runner starts at boot as a service. Labels like env=prod go on every computer that joins, so your agents can pick computers by them. Computers lists your open codes, and Revoke stops one at once.', href: '/docs/computers#add-many-computers' },
  { n: 66, date: '2026-11-24', title: 'Home stays in one column', body: 'Home no longer asks what brings you to Languid; answer that anytime in Settings, About you. Home keeps your greeting, the box and its suggestions together in the middle of the page.', href: '/profile' },
  { n: 65, date: '2026-11-24', title: 'Discord bots in three steps', body: 'Adding a bot is now three numbered steps: create the app, copy the token, connect. The form picks the agent you’re using, and each bot shows its Discord picture.', href: '/discord' },
  { n: 64, date: '2026-11-24', title: 'Chats get their titles again', body: 'New chats are named from their first message again, instead of showing the message itself. Recent chats that never got a name get one too, once.', href: '/docs/agents#threads' },
  { n: 63, date: '2026-11-24', title: 'Tidier Discord, Notifications, Computers and Billing', body: 'These pages are now lists to scan, with a tag only when something needs you. Discord bots show which agent answers and how, with any fix at the top. Notifications puts each place on one row with its switch. Each computer has its own page with its system, when it was last seen and the agents it works for, and Disconnect last. Billing shows credit, plans and payments as rows, with one box at the top when something needs paying. Times show in your time zone.', href: '/computers' },
  { n: 62, date: '2026-11-24', title: 'A cleaner New Machine form', body: 'Pick a template from small chips, then fill in rows that line up. Under When, only the option you choose shows more, in one line: every 1 day starting at a time in your time zone. Time zones show by city, and the permissions row is now called Can.', href: '/docs/machines' },
  { n: 61, date: '2026-11-24', title: 'Home greets you in your own time', body: 'Home’s Morning, Afternoon or Evening now follows your own clock, and Machines you set up from Home start at the hour you expect.', href: '/home' },
  { n: 60, date: '2026-11-24', title: 'A steadier chat', body: 'The top bar and the message box stay put when you scroll past the start or end of a thread, and the line under the top bar is gone.', href: '/docs/agents#the-chat' },
  { n: 59, date: '2026-11-24', title: 'A warmer Home', body: 'Home now greets you and opens on one big box: tell your agent what to work on and press Enter. Under it are three ideas from what your agent knows, one of them a Machine you can set up in a click, and a line when something needs you.', href: '/home' },
  { n: 58, date: '2026-11-24', title: 'Tidier Machines pages', body: 'Machines are now a list to scan: when each one runs, on which model, and when it last ran, with a tag only when one is off, broken or waiting on you. A Machine’s page puts the switch at the top, then details, recent runs and settings, with Delete last. Times show in your time zone, and models show by name.', href: '/docs/machines' },
  { n: 57, date: '2026-11-24', title: 'Everything in its place', body: 'Your agent’s name in the sidebar opens their page, with tabs for Memory, Machines, Activity, Standards, Records and Settings; the button beside it switches agents. Settings, at the foot of the sidebar, holds your account: models, computers, Discord, apps, usage and billing. Permissions now stay with your agent in every browser.', href: '/settings' },
  { n: 56, date: '2026-11-24', title: 'Fewer failed tool calls', body: 'When your agent calls a tool the wrong way, it’s told what each missing argument is for. If the same call fails the same way three times, the turn stops instead of spending more credit, and repeats show in the chat as one line.', href: '/docs/agents#the-chat' },
  { n: 54, date: '2026-11-24', title: 'Telegram topics are optional', body: 'Turn off Threads as topics on a bot’s page to keep your Telegram direct messages as one thread. Bot messages like link confirmations and approvals now read as plain notices.', href: '/docs/telegram#threads-and-topics' },
  { n: 52, date: '2026-11-24', title: 'Clearer tool server settings', body: 'Each MCP server in Settings → Tools is now one row you can open to its tools. Servers that need you, to sign in or to set a new tool, open on their own.', href: '/docs/tools' },
  { n: 51, date: '2026-11-24', title: 'Tray shows connected again', body: 'The menu-bar and tray apps no longer stay on Reconnecting after the service has a brief error; they show Connected as soon as your computer is back. Run languid update on each computer.', href: '/docs/computers#the-snail-menu' },
  { n: 50, date: '2026-11-24', title: 'Standards', body: 'Evals are now called Standards: what you expect from your agent. Click 👍 or 👎 under a reply and Save as a standard, then check your agent against them from Standards in your agent’s menu.', href: '/docs/standards' },
  { n: 49, date: '2026-11-24', title: 'MCP tools docs with links', body: 'The MCP tools page now links to each place it names, lists example servers to add, and opens your agent’s Tools settings from /settings/tools.', href: '/docs/tools' },
  { n: 48, date: '2026-11-24', title: 'Tidier Telegram pages', body: 'The Telegram pages are now lists you can scan, with your agents shown by name. In chat, web searches, fetched pages, tasks and notifications show what they looked up or sent.', href: '/docs/telegram' },
  { n: 47, date: '2026-11-24', title: 'Plainer wording', body: 'Settings, Memory, Discord, approvals and the docs now call your agent by name and read more plainly.', href: '/docs/agents' },
  { n: 46, date: '2026-11-24', title: 'Chat breathes easier', body: 'The conversation sits centered beside the sidebar at a comfortable line length, with even spacing between messages, smaller reaction buttons and a slimmer message box.', href: '/docs/agents#the-chat' },
  { n: 45, date: '2026-11-24', title: 'Machines that inherit', body: 'A Machine can now inherit from a parent Machine. Each run starts with the parent’s goal, may do only what both Machines allow, and picks up any change to the parent on the next run. Make the parent a template to share one set of rules across several Machines. The Machines tab shows each family as a tree. Machines can also run once for each new item your agent can read.', href: '/docs/machines#machines-that-inherit' },
  { n: 44, date: '2026-11-24', title: 'Memory Machine', body: 'The Machine that keeps your agent’s memory up to date is now called Memory. Machines you already have keep their names, and you can rename them on their page.', href: '/docs/machines' },
  { n: 43, date: '2026-11-24', title: 'Telegram threads as topics, and /stop', body: 'In your Telegram DMs, each thread is now its own topic, listed in a sidebar. Send /new for a new one and /stop to stop your agent mid-answer. New bots join groups with no BotFather settings to change, and Link Telegram works again.', href: '/docs/telegram#threads-and-topics' },
  { n: 42, date: '2026-11-24', title: 'Feels quicker on your phone', body: 'Buttons answer the moment you tap them, pages fade into each other, and a form you sent waits visibly so you never tap twice. Add Languid to your Home Screen and it opens like an app.', href: '/home' },
  { n: 41, date: '2026-11-24', title: 'Clearer notification settings', body: 'Settings, Notifications reads more plainly. Each place has a Notify me here switch, and a test message now says who it’s from and what it’s for.', href: '/docs/notifications' },
  { n: 40, date: '2026-11-24', title: 'Tools from MCP servers', body: 'Add an MCP server under Settings → Tools, sign in once, and pick which of its tools your agent may use and which ask you first. Servers on your own computer work too: add them with languid mcp add, or bring them over from Claude Desktop, Cursor and VS Code with languid mcp import.', href: '/docs/tools' },
  { n: 39, date: '2026-11-24', title: 'Talk to your agents on Telegram', body: 'Link your Telegram account to an agent and chat in DMs or groups, with images and Allow and Deny buttons for anything that needs your OK. Give an agent its own bot from BotFather for its own name, and get notifications on Telegram too.', href: '/docs/telegram' },
  { n: 38, date: '2026-11-24', title: 'Smoother on phones and tablets', body: 'Tapping a field on iPhone no longer zooms the page. Menus show their full label, tables in chat scroll sideways instead of breaking words, and the app lays out properly on a 768px-wide tablet. Code blocks in chat keep Copy in their corner instead of a row of their own.', href: '/docs' },
  { n: 37, date: '2026-11-24', title: 'Suggested Machines in the chat', body: 'When work repeats, your agent suggests a Machine right in the thread: what it does, when it runs, what it may do and about what it costs. Set it up, edit it first, or say not now. Afterwards the thread shows its next run, latest runs and cost.', href: '/docs/machines#suggested-machines' },
  { n: 36, date: '2026-11-24', title: 'Safer file reads and Auto', body: 'Your agent’s file tools no longer open keys, tokens or sign-ins on your computers, or search your whole home folder. Auto now asks you about network requests, commands it can’t read plainly, and changes to startup files. Run languid update on each computer.', href: '/docs/computers#what-runs-without-asking' },
  { n: 35, date: '2026-11-24', title: 'Web search on your Languid credit', body: 'Your agents now search on your Languid credit by default, with no key to set up. You can still pick your own Brave Search, Exa, Tavily or now Parallel key under Web search on Model connections.', href: '/settings/models#search' },
  { n: 34, date: '2026-11-24', title: 'Your agent can use your desktop', body: 'Install Cua Driver on a connected computer and your agent can see its screen, open apps, click, type and scroll. Every step asks you first, and password managers, System Settings and Languid itself stay off limits.', href: '/docs/computers#see-the-screen-and-use-apps' },
  { n: 33, date: '2026-11-24', title: 'Windows installs Node and Git Bash for you', body: 'The Windows installer now brings Node and Git Bash when your PC doesn’t have them, with no admin rights needed. One PowerShell command sets up everything.', href: '/docs/windows#2-install-the-cli' },
  { n: 32, date: '2026-11-24', title: 'Web search moved to Model connections', body: 'Pick your search service and add your own Brave Search, Exa or Tavily key on Model connections, next to your model keys. Notifications now covers only where your agents reach you.', href: '/settings/models#search' },
  { n: 31, date: '2026-11-24', title: 'A simpler Home and sidebar', body: 'Home now opens on your latest thread, then what needs your decision, then a box to start something new. Messages from Languid have their own place: Notifications, in the sidebar. Your agent’s pages are in the menu under their name.', href: '/home' },
  { n: 30, date: '2026-11-23', title: 'Inkling 2 Small is Languid’s hosted model', body: 'Picked by Languid now focuses on Inkling 2 Small. Connect ChatGPT, Grok, Claude or OpenRouter on Model connections to run any other model.', href: '/docs/models#languids-models' },
  { n: 29, date: '2026-11-23', title: 'Billing is live', body: 'Buy model credit ($10 to $500) and subscribe to a cloud sandbox or volume on Billing. Stripe handles checkout, receipts, and payment methods.', href: '/billing' },
  { n: 28, date: '2026-11-23', title: 'Languid CLI 1.2.0', body: 'Run languid update to get agent app-password commands, authenticated service permissions, problem reports, and clearer approval prompts in Pi.', href: '/docs/commands#updates' },
  { n: 27, date: '2026-11-23', title: 'A quieter Inbox', body: 'Your Inbox stays quiet when no approvals are pending. Messages still appear as usual.', href: '/inbox' },
  { n: 26, date: '2026-11-23', title: 'Chat picks up after a restart', body: 'Languid resumes accepted chat messages after a restart, even if the service stopped suddenly. Your agent sees results already saved and can check the outcome of interrupted steps before trying them again.', href: '/docs/turn#where-each-thing-lives' },
  { n: 25, date: '2026-11-23', title: 'Developer API guide', body: 'Use the Developer API guide to send messages, follow runs, and answer approvals from your own code.', href: '/docs/developer-api' },
  { n: 24, date: '2026-11-23', title: 'A simpler bar in mobile chat', body: 'Tap the menu to go Home, switch threads, or start a new one. Tap the gear for your agent’s settings and details.', href: '/home' },
  { n: 23, date: '2026-11-23', title: 'Authenticated calls to other services', body: 'Your agent can call services like Delvetown and Bluesky as their own account, with no passwords pasted into chat. Each service asks for your OK once; manage approved services under Settings → Records.', href: '/docs/app-passwords#call-services-directly' },
  { n: 22, date: '2026-11-23', title: 'A cleaner mobile app view', body: 'On a phone, Home and chat share one top bar and a slide-over menu with your Inbox, agents, threads and settings. The composer respects your screen’s safe area and stays anchored as the keyboard opens and closes.', href: '/home' },
  { n: 21, date: '2026-11-22', title: 'App passwords for your agent', body: 'Open your agent’s Settings to create an app password, sign in as your agent in another app, or revoke a password when you’re done.', href: '/docs/app-passwords' },
  { n: 20, date: '2026-11-22', title: 'Home shows what to do next', body: 'Home now leads with setup: connect this computer, connect Claude, ChatGPT, Discord or your model plans, and give an agent a job. Below that, answer what’s waiting, start a thread with any agent, and pick up where you left off, with your agents’ jobs and today’s activity.', href: '/home' },
  { n: 19, date: '2026-11-20', title: 'Notifications from your agents', body: 'Your agents can notify you on Discord, by email or in your browser when something needs you, from a chat or a Machine. Choose where on Notifications, in the menu under your name.', href: '/docs/notifications' },
  { n: 18, date: '2026-11-20', title: 'Report a problem from your computer', body: 'Run languid report to tell Languid what went wrong, with your computer’s Languid logs if you say yes. When the Windows installer or computer setup fails, Languid gets the error, and you can send more.', href: '/docs/windows#if-it-doesnt-work' },
  { n: 17, date: '2026-11-20', title: 'Languid on Windows', body: 'A new guide walks you through Languid on Windows: make your account, install the CLI and tray from PowerShell, connect your PC to your agents, and reach them over MCP.', href: '/docs/windows' },
  { n: 16, date: '2026-11-20', title: 'Share usage with Languid', body: 'Turn on Share usage with Languid under About you to share which pages you open and any errors your browser hits, so we can fix what gets in your way. It never shares your messages, and it stays off until you turn it on.', href: '/profile#sharing' },
  { n: 15, date: '2026-11-20', title: 'See what your agent has done', body: 'Activity, in the sidebar under your agent, lists every run: what started it, the model, how long it took, what it cost, and whether it asked you or failed.', href: '/docs/agents#activity' },
  { n: 14, date: '2026-11-20', title: 'Cloud sandbox docs', body: 'The docs cover the cloud sandbox computer and its volume: what each costs, how the 100 hours work, and what happens when you cancel. Billing links to them.', href: '/docs/computers#a-cloud-sandbox' },
  { n: 13, date: '2026-11-20', title: 'Tasks run in the background', body: 'When your agent starts a task, they keep working with you while it runs in a thread of its own. When the task ends, its result comes back to your conversation and your agent picks it up, even after a restart. Open thread shows the task’s work.', href: '/docs/agents#tasks' },
  { n: 12, date: '2026-11-20', title: 'Your agent can set up Machines', body: 'Ask your agent for background work, like a morning summary, and your agent sets up the Machine after you approve it. A Machine can do only what your agent may do.', href: '/docs/machines#asking-your-agent-to-set-one-up' },
  { n: 11, date: '2026-11-20', title: 'Send while your agent works', body: 'Messages you send while your agent is working wait under the chat until their next step, and you can edit or remove them until then. Stop ends the run and puts anything still waiting back in the box.', href: '/docs/agents#threads' },
  { n: 10, date: '2026-11-20', title: 'Speech and models from your own code', body: 'Turn speech into text and run models from your own scripts, billed to your credit at cost plus 5%. Pick flex to pay least when you can wait.', href: '/docs/api' },
  { n: 9, date: '2026-11-20', title: 'Switch agents from the sidebar', body: 'The sidebar shows one agent at a time. Click the agent’s name to switch to another agent or make a new one. Languid remembers the last agent you opened.', href: '/docs/agents#make-an-agent' },
  { n: 8, date: '2026-11-20', title: 'Work carries on after updates', body: 'When Languid restarts for an update, your agent picks up where they left off.', href: '/docs/turn#where-each-thing-lives' },
  { n: 7, date: '2026-11-19', title: 'Auto approval', body: 'Choose Auto under Permissions and a small model approves the steps you asked for that can be undone. Anything else waits for you in the Inbox. Each check is billed to your credit at cost plus 5%.', href: '/docs/computers#auto' },
  { n: 6, date: '2026-11-19', title: 'Machines', body: 'Give your agent work to do in the background, on a schedule or when a job ends. Start with Memory, which reads finished conversations and keeps your agent’s memory up to date. Open Machines in the sidebar under your agent.', href: '/docs/agents#machines' },
  { n: 5, date: '2026-11-19', title: 'One Inbox for every request', body: 'The Inbox lists everything your agents are waiting on you for, from every thread, with Allow and Deny. The sidebar counts what’s waiting.', href: '/inbox' },
  { n: 4, date: '2026-11-19', title: 'Cheaper long threads', body: 'When a long thread goes quiet, Languid summarizes it while the model still has it cached, so your next message costs less. This is on for Languid’s hosted models.', href: '/docs/agents#long-threads' },
  { n: 3, date: '2026-11-19', title: 'Copy a reply', body: 'Copy any reply with the button beside 👍 and 👎.', href: '/docs/agents#the-chat' },
  { n: 2, date: '2026-11-18', title: 'Speak a message', body: 'Tap the mic in the composer and talk. Your words appear as text you can edit before you send.', href: '/docs/agents#the-chat' },
  { n: 1, date: '2026-11-18', title: 'Images in the chat', body: 'Paste or drop images into the chat to show your agent what you mean.', href: '/docs/agents#images' },
]

export const LATEST_NEWS = Math.max(...NEWS.map((e) => e.n))
export const NEWS_COOKIE = 'languid_news'
export const NEWS_PATH = '/whats-new'

/** Whether the sidebar's dot shows: something new since the `n` in the owner's cookie. */
export function newsUnread(seen: string | undefined): boolean {
  const n = Number(seen)
  return !(Number.isInteger(n) && n >= LATEST_NEWS)
}

const day = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

const CSS =
  '<style>' +
  '.news{list-style:none;margin:var(--s-5) 0 0;padding:0;display:flex;flex-direction:column;gap:var(--s-5)}' +
  '.news time{display:block;font-size:var(--t-xs);color:var(--muted);margin:0 0 .3rem}' +
  '.news>li{padding:0;text-indent:0}.news>li::before{content:none}' +
  '.app-body>main .news h2{margin:0 0 .35rem;font-size:1.15rem}.news h2 a{color:inherit}.news p{margin:0}' +
  '</style>'

export function newsPage(): Page {
  return page(
    200,
    'What’s new · Languid',
    CSS +
      `<h1>What’s new</h1>` +
      `<ol class="news">${NEWS.map((e) => `<li><time datetime="${esc(e.date)}">${esc(day(e.date))}</time><h2><a href="${esc(e.href)}"${e.href.startsWith('/docs') ? ' target="_blank" rel="noopener"' : ''}>${esc(e.title)}</a></h2><p>${esc(e.body)}</p></li>`).join('')}</ol>`,
    { path: NEWS_PATH, app: true, settings: true },
  )
}
