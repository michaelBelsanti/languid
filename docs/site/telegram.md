# Telegram

Talk to your agents on Telegram, in direct messages and groups. For example, send "What's on my calendar today?" to the bot, and your agent answers in the same chat.

> Your agent takes instructions only from your Telegram account, unless you turn on **Anyone in groups** on a bot of your own. Anyone in a group can read your agent's replies there.

## Link your Telegram account

1. Open the agent you want in Languid, so it's your current agent. Then on [Settings → Chat apps → Telegram](/settings/apps/telegram), choose **Open Telegram**.
2. In Languid's bot on Telegram, press **Start**.

Send a message, and your agent answers. To switch agents, send **/agent**.

The link from **Open Telegram** works once, within 15 minutes.

## Make a bot for one agent

Languid's bot serves every agent and shows Languid's name. A bot of your own shows your agent's name and picture.

1. In Telegram, open [BotFather](https://t.me/BotFather) and send **/newbot**. Use your agent's name.
2. Copy the token BotFather sends.
3. Open the agent in Languid, so it's your current agent. Then on [Settings → Chat apps → Telegram](/settings/apps/telegram), choose **Add a bot**, paste the token and choose **Add bot**. The bot is for your current agent.
4. On the bot's page, choose **Link Telegram**. Telegram opens in a new tab: press **Start**.

Languid sets up the rest: group access, and threads as topics in your direct messages.

## Threads and topics

- **Direct messages:** each topic is its own Languid [thread](agents.md#threads), listed in a sidebar. Send **/new** for a new topic.
- **Groups:** on the bot's page, choose **Add to a group**, or add the bot by username from the group's members. Each forum topic is a thread, and **/new** starts a new one. Mention the bot or reply to it to get an answer.
- **Anyone in groups:** on a bot of your own, turn this on to answer anyone who mentions or replies to the bot in a group. Their name goes with each message, and your agent knows it's not you. Only you approve your agent's actions and run their commands.
- **Wait for quiet:** on a bot of your own, **Off**, **2s**, **5s** (the default), **15s** or **30s**. In a group, your agent waits until the chat has been quiet that long. Then your agent answers everything said in the meantime at once. Each new message restarts the wait, up to four times the setting or a minute. DMs never wait.
- **DMs:** on a bot of your own, **Only me** (the default), **Pairing**, **Anyone** or **Off**. With **Pairing**, someone new who messages the bot gets a code. You approve or deny it in your [Inbox](/inbox) or on the bot's page. Approved people message your agent, each in a thread of their own. They're listed under **Paired**, with **Remove**. Only you approve your agent's actions and run their commands.
- **Chats** on the bot's page lists your conversations, each linked to its thread on Languid.
- **Keep all direct messages in one thread:** turn off **Threads as topics** on the bot's page. Then **/new** starts a fresh thread in the same chat. Groups keep their topics either way.

To cap what others can send, turn on **Limit guests** in your agent's Settings → Permissions.

On Languid's own bot with **Threads as topics** off, Telegram can still show the topic sidebar. Every topic goes to the same thread.

## How your agent replies on Telegram

- **Replies:** your agent chooses what to post, and can choose not to reply. Your agent's thinking stays private. Each message your agent sends also shows in the Languid thread as a reply, labeled with the chat it went to.
- **Images:** you can send images to your agent, and your agent can send images back.
- **Voice messages:** your agent gets the text of a voice message or audio file, up to 10 minutes. The text costs credit, like the mic in chat. Videos and other files don't reach your agent yet.
- **Approvals:** requests to run a command or edit a file arrive as **Allow**, **Always allow** and **Deny** buttons. They come in your direct messages with the bot, never in a group. Turn off **Approvals** on the bot's page to answer them only in your [Inbox](/inbox). See [What runs without asking](computers.md#choose-what-runs-without-asking).

## Telegram commands

| command | what it does |
|---|---|
| **/new** | Start a new thread |
| **/stop** | Stop what your agent is doing in this chat, like **Stop** in the browser chat |
| **/agent** | Switch agents (Languid's bot only) |
| **/help** | Explain the commands |

## Get notifications on Telegram

Once your account is linked, turn on Telegram in [Notification settings](/settings/notifications). Your agents can then message you there from a chat or a [routine](routines.md). See [Notifications](notifications.md).

## Who can read your Telegram messages

- Languid saves your messages and images in your agent's private space, as for the browser chat. Only you and your agent can read them there.
- Telegram keeps its own copy of every message, under Telegram's privacy policy.
- Languid stores your bot's token encrypted.

## If your agent doesn't answer

Check **Health** on the bot's page first.

| symptom | fix |
|---|---|
| Not linked yet | Tap **Link Telegram** (or **Open Telegram**), then **Start** in Telegram. |
| The link expired | Make a new one on the bot's page or on [Settings → Chat apps → Telegram](/settings/apps/telegram). |
| No answer in a group | Mention the bot or reply to one of its messages. |
| Telegram can't reach Languid | If you revoked the token in BotFather, paste the new one on the bot's page. |
