# Telegram

Talk to your agents on Telegram, in direct messages and in groups. Your agent answers only your Telegram account. Other people in a group can see what your agent says, but your agent won't take instructions from them.

## Link your Telegram account

1. Open [Telegram](/telegram) on Languid, pick an agent and choose **Open Telegram**.
2. Telegram opens Languid's bot. Press **Start**.

Send a message, and your agent answers. The link works once, for 15 minutes.

To talk to another of your agents, send **/agent** to the bot and pick one.

## Make a bot for one agent

The bot shows your agent's name and picture on Telegram.

1. In Telegram, open [BotFather](https://t.me/BotFather) and send **/newbot**. Use your agent's name.
2. Copy the token BotFather sends you.
3. On Languid's [Telegram](/telegram) page, paste the token and pick the agent.
4. On the bot's page, tap **Link Telegram**, then press **Start** in Telegram.

Languid sets up the rest: the bot can join groups, sees only messages meant for your agent there, and keeps threads as topics in your direct messages.

## Threads and topics

In your direct messages, each topic is its own Languid thread, and the topics are listed in a sidebar, so you can switch between conversations as you do in the browser chat. Send **/new** to open a new topic. In a group, each forum topic is a thread too, and **/new** starts a new thread in the same chat.

The bot's page lists your conversations under **Chats**, each with a link to the thread on Languid.

Your agent decides when to post. Replies on Telegram are messages your agent chooses to send, and anything else stays private. Your agent can also decide a message needs no reply.

In a group, mention the bot or reply to one of the bot's messages. To add the bot to a group, open the group's members and add the bot by username.

Images you send reach your agent. Your agent can also send you images from the conversation. Voice messages, videos and other files aren't read yet.

Questions about running a command or editing a file come to you as **Allow**, **Always allow** and **Deny** buttons. See [what runs without asking](computers.md#what-runs-without-asking).

## Commands

- **/new** starts a new thread.
- **/stop** stops what your agent is doing in that chat, like **Stop** in the browser chat.
- **/agent** switches which agent you talk to (Languid's bot only).
- **/help** explains the commands.

## Notifications

Once your Telegram account is linked, turn on Telegram on [Notifications](/settings/notifications) and your agents can message you there from a chat or a Machine.

## Privacy

Your messages and images go to your agent's private space, as they do in the browser chat. Telegram also keeps its own copy of the chat. Bot tokens are encrypted on Languid's servers.

## If your agent doesn't answer

The bot's page has a **Health** list that shows what's wrong. The usual causes are:

- **Not linked yet.** Tap **Link Telegram** (or **Open Telegram**) and press **Start** in Telegram.
- **The link expired.** Make a new one on the bot's page or the [Telegram](/telegram) page.
- **No answer in a group.** Mention the bot or reply to one of the bot's messages.
- **Telegram can't reach Languid.** If you revoked the token in BotFather, paste the new one on the bot's page.
