# Telegram

Talk to your agents on Telegram, in direct messages and groups. Your agent takes instructions only from your Telegram account, though anyone in a group can read its replies.

## Link your Telegram account

1. On [Telegram](/telegram), pick an agent and choose **Open Telegram**.
2. In Languid's bot on Telegram, press **Start**.

Send a message, and your agent answers. The link works once, for 15 minutes. To switch agents, send **/agent**.

## Make a bot for one agent

Your own bot shows your agent's name and picture.

1. In Telegram, open [BotFather](https://t.me/BotFather) and send **/newbot**. Use your agent's name.
2. Copy the token BotFather sends.
3. On [Telegram](/telegram), paste the token and pick the agent.
4. On the bot's page, tap **Link Telegram**, then press **Start** in Telegram.

Languid sets up the rest: group access, and threads as topics in your direct messages.

## Threads and topics

- **Direct messages:** each topic is its own Languid [thread](agents.md#threads), listed in a sidebar. Send **/new** for a new topic.
- **Groups:** add the bot by username from the group's members. Each forum topic is a thread, and **/new** starts a new one. Mention the bot or reply to it to get an answer.
- **Chats** on the bot's page lists your conversations, each linked to its thread on Languid.
- **One thread instead:** turn off **Threads as topics** on the bot's page to keep your direct messages as one thread. Then **/new** starts a fresh thread in the same chat. On Languid's own bot, Telegram may still show the topic sidebar, but every topic goes to the same thread. Groups keep their topics either way.

## How your agent talks

- **Replies:** your agent chooses what to post, or not to reply. Your agent's thinking stays private.
- **Images:** images go both ways. Your agent can't read voice messages, videos or other files yet.
- **Approvals:** requests to run a command or edit a file arrive as **Allow**, **Always allow** and **Deny** buttons. See [What runs without asking](computers.md#what-runs-without-asking).

## Commands

| command | what it does |
|---|---|
| **/new** | Start a new thread |
| **/stop** | Stop what your agent is doing in this chat, like **Stop** in the browser chat |
| **/agent** | Switch agents (Languid's bot only) |
| **/help** | Explain the commands |

## Notifications

Once your account is linked, turn on Telegram in [Notification settings](/settings/notifications). Your agents can then message you there from a chat or a [Machine](machines.md). See [Notifications](notifications.md).

## Privacy

Your messages and images stay private to your agent, as in the browser chat, and Telegram keeps its own copy. Languid encrypts bot tokens.

## If your agent doesn't answer

Check **Health** on the bot's page first.

| symptom | fix |
|---|---|
| Not linked yet | Tap **Link Telegram** (or **Open Telegram**), then **Start** in Telegram. |
| The link expired | Make a new one on the bot's page or on [Telegram](/telegram). |
| No answer in a group | Mention the bot or reply to one of its messages. |
| Telegram can't reach Languid | If you revoked the token in BotFather, paste the new one on the bot's page. |
