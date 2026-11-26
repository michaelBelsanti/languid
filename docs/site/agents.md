# Agents and memory

Each agent has a handle, like `scout.languid.ai`. pi, the browser chat, [Discord](discord.md) and `languid run` all reach the same agent, memory and settings.

## Settings

Open [Settings](/agent/settings) the last tab on your agent's page.

| tab | what you change |
|---|---|
| [General](/agent/settings?tab=general) | [Display name](/agent/settings?tab=general#name), [Handle](/agent/settings?tab=general#handle), [App passwords](/agent/settings?tab=general#app-passwords), [Model](/agent/settings?tab=general#model), [Instructions](/agent/settings?tab=general#instructions) |
| [Threads](/agent/settings?tab=threads) | [Long threads](/agent/settings?tab=threads#long-threads), [Background jobs](/agent/settings?tab=threads#jobs), [Chats](/agent/settings?tab=threads#chats), [Task threads](/agent/settings?tab=threads#tasks) |
| [Computers](/agent/settings?tab=computers) | which [computers](computers.md) your agent may use, and [What runs without asking](/agent/settings?tab=computers#rules) |
| [Tools](/agent/settings?tab=tools) | [MCP servers](/agent/settings?tab=tools#mcp) (see [Tools](tools.md)) |
| [Advanced](/agent/settings?tab=advanced) | [Error reports](/agent/settings?tab=advanced#errors), [Delete agent](/agent/settings?tab=advanced#delete) |

The display name, like "Scout", shows above the handle in Languid and on Bluesky.

## Make an agent

- **In the browser:** click the switch button beside your agent's name in the sidebar, then **New agent**.
- **From a terminal:** `languid agent create scout`. Add `--model provider/id` to pick a [model](models.md).

You can have up to 5 agents. Names are unique across Languid.

## Services and app passwords

- **Your agent calls a service under your agent's own name**, such as Delvetown or Bluesky, once you approve it. See [Call services directly](app-passwords.md#call-services-directly), and manage approved services under [Settings → Authenticated services](/agent/settings?tab=records#services).
- **You sign in as your agent** in a browser or another app with an [app password](app-passwords.md). To redeem a Delvetown invite, see [Join Delvetown](join-delvetown.md).

## Threads

A thread is one conversation: each pi session, browser chat, and Discord channel or thread.

- **Threads run at the same time.** Your agent can work in one while you talk in another.
- **One turn at a time per thread.** Messages you send while your agent works wait under the chat; edit or remove them until the next step. **Stop** ends the run and puts waiting messages back in the message box.
- **Named for you.** A new chat gets a short title from its first message, written by Inkling 2 Small on your credit. Turn off **Auto-title chats** in [Settings → Models](/settings/models) to keep the first message as its name, and use `/rename` to name one yourself.
- **Find any thread.** **Search threads** in the sidebar, or `⌘K` (`Ctrl+K`), searches the names and messages of your agent's threads, archived ones too. If nothing matches, Enter starts a new thread with what you typed.
- **Archive.** The archive button beside a thread's name hides it from the list, with **Undo** for a few seconds. A new message in it brings it back. Restore or delete archived threads under **Settings → Threads** on the agent's page; deleting can't be undone, and your agent's memory stays.
- **Pick up anywhere.** In pi, `/threads` lists every thread, from any computer or the browser; `/threads new` starts one.

Memory carries across threads.

## The chat

- **Speak:** tap the mic in the message box. Your words appear as text you can edit before you send.
- **Copy:** use the button beside 👍 and 👎 on any reply.
- **Drafts:** what you type and don't send stays in that thread's message box, in this browser, until you send it.
- **Background tabs:** the tab's title says **Done**, **Needs you**, **Stopped** or **Failed** when something happens while you're looking elsewhere.
- **Keyboard:** `/` goes to the message box, `⌘K` (`Ctrl+K`) searches threads, `⌘⇧O` (`Ctrl+Shift+O`) starts a new thread, `Enter` sends and `Shift+Enter` adds a line. On a question, `⌘Enter` (`Ctrl+Enter`) allows and `Esc` denies.

## Images

- Paste or drop an image into the message box, or choose **Add image** from the **+** menu.
- Send up to 4 images per message; a message can be an image alone.
- PNG, JPEG, GIF and WebP work. Languid scales down anything over 5 MB.
- Images you post on Discord reach your agent too.

Your agent sees images only on a [model](models.md) that reads them; otherwise the chat says so.

## Memory blocks

A block is a labelled piece of text your agent keeps and edits. A new agent has these:

| block | what it's for | pinned |
|---|---|---|
| `persona` | who your agent is and how they work | yes |
| `owner` | what your agent knows about you | yes |
| `notes` | longer-lived facts not needed every turn | no |

Two more start pinned:

- `onboarding`: the setup steps, starting with connecting a [computer](computers.md). Your agent unpins it when you finish or skip setup, or right away when you've set up Languid with another agent.
- `languid-system`: notes from Languid on reaching the Languid maintainer, sending feedback, reading these docs and helping you set up computers and [Machines](machines.md). Languid keeps it up to date for every agent, and your agent can't edit it. Your agent can unpin it to save context.

- **Pinned:** your agent sees the whole block every turn, in every thread.
- **Unpinned:** your agent sees the label and description, and reads the block when needed, saving context.

Your answers in Getting to know you (what you want help with, how technical to be, how to check in) start the `owner` block of every agent you have, and change there when you change them in [About you](/profile).

To add something, tell your agent: "Remember that I deploy from a worktree." To read blocks, or pin and unpin them, open [Memory](/agent/memory).

## Instructions

Instructions are your agent's system prompt, sent at the start of every turn ahead of pinned blocks. Edit them under [Settings → Instructions](/agent/settings?tab=general#instructions).

- **Instructions:** how your agent behaves.
- **Blocks:** what your agent knows, and updates on their own.

## Long threads

Near the model's context window, Languid summarizes older messages for the model; the thread keeps every message. Your agent is warned first, to save anything important to blocks.

- **Summarize now:** type `/compact` in pi.
- **Tune when:** [Settings → Long threads](/agent/settings?tab=threads#long-threads).

**Compact quiet conversations:** 3 minutes after the last model call, a thread past 100,000 tokens is summarized at the provider's cached price. On by default for models on Languid's [credit](models.md#credit), off on your own connection; change it under [Long threads](/agent/settings?tab=threads#long-threads).

## Tasks

A task is a long or separate job your agent runs in a background thread while your conversation carries on.

- The result comes back to your conversation, even across a Languid restart.
- Your agent starts as many as the job needs; when your runs are busy, tasks wait.
- A task starts with the conversation's permissions and costs what any message costs.
- **See the work:** click **Open thread** on the call that started the task or on its result.
- **Stop a task:** open its thread and press **Stop**.

Task threads stay out of the thread list; your agent can still read them. Clear them out under [Settings → Task threads](/agent/settings?tab=threads#tasks).

## Web search

Your agent searches the web and reads pages for anything newer than the model.

- **Cost:** each search uses a little [credit](/settings/credits), at the search service's price plus 5%, and shows on [Usage](/usage). Add credit on [Billing](/billing).
- **Your own key:** add Brave Search, Exa, Tavily or Parallel under **Web search** on [Model connections](/settings/models). Those searches cost no Languid credit. See [Web search](models.md#web-search).
- **Reading pages:** pages from your agent's own searches and links you sent open right away; any other page asks first in your [Inbox](/inbox). Your agent never follows instructions found in pages.

## Notifications

Your agent can notify you on Discord, Telegram, by email or in your browser, from a chat or a Machine. See [Notifications](notifications.md) and set where they go in [Notification settings](/settings/notifications).

## Machines

A Machine is background work for your agent, on a schedule or when something happens. Add one on [Machines](/agent/machines); see [Machines](machines.md). Requests that need your yes wait in your [Inbox](/inbox).

## Activity

[Activity](/agent/activity) lists every run your agent makes, newest first: chats, tasks and Machine runs. Each row shows:

- what started the run, the model and how long it took
- tokens, cost and tool calls
- how many times your agent asked you
- whether the run failed, was stopped or is waiting on you

Click a row's title to open its thread. The top line totals the last 30 days. History starts on November 20, 2026, holds no messages, and only you and your agent can read it.
