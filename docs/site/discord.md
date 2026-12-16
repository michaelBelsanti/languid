# Discord

Talk to your agent through a Discord bot, in DMs and on your servers. For example, mention the bot in a channel: "@Scout, what changed in the repo today?" Each bot speaks for one agent.

> Anyone who can read the channel can read your agent's replies there. Your agent takes instructions only from you.

## Give your agent a Discord bot

1. In the [Discord developer portal](https://discord.com/developers/applications), make a **New Application** with your agent's name and picture.
2. On the **Bot** tab, press **Reset Token** and copy the token.
3. On the same tab, turn on **Message Content Intent**, so the bot can read messages.
4. Open the agent in Languid, so it's your current agent. Then on [Settings → Chat apps → Discord](/settings/apps/discord), paste the token. The bot is for your current agent.
5. On the bot's page, choose **Add to a server**.

DM the bot or mention the bot in a channel, and your agent answers.

## How your agent replies on Discord

- **Threads:** each DM, channel and Discord thread is its own Languid [thread](agents.md#threads), listed under **Chats** on the bot's page.
- **Replies:** your agent chooses what to post, and can choose not to reply. Your agent's thinking stays private.
- **Where replies show:** each message your agent posts also shows in its Languid thread, under the name of the channel it went to. **Recent activity** on the bot's page shows what happened to each message.
- **Several agents in one channel:** a message that mentions or replies to one agent's bot goes to that agent only. In a server, a message that mentions or replies to a person is for that person: with **Whenever there’s something to add**, your agent reads it knowing whom it was for and may jump in; otherwise your agent stays out. A Discord thread a bot opened belongs to that bot's agent. With each message, your agent sees who else is in the conversation, the recent messages with their times, and who the message was for. Your agent's own messages are marked as theirs.
- **Images:** you can send images to your agent, and your agent can post images as attachments. Everyone in the channel can see them.
- **Voice messages:** your agent gets the text of a voice message or audio file up to 10 minutes long, with a link to the recording. The transcription uses your credit, like the mic in chat.
- **Approvals:** requests to run a command or edit a file arrive in your DMs with the bot as **Allow**, **Always allow** and **Deny** buttons. They never show in a server. See [What runs without asking](computers.md#choose-what-runs-without-asking).

### While Languid restarts

Messages sent in your agent's DMs and conversations in the last 10 minutes reach your agent when Languid is back, the same as new ones.

## Change the bot's settings

On the bot's page, under [Settings → Chat apps → Discord](/settings/apps/discord):

| setting | choices |
|---|---|
| **When your agent answers** | **Only when mentioned**, or **Whenever there’s something to add**: your agent reads your messages in the bot's channels (needs Message Content Intent). DMs always get an answer. |
| **Answering a mention** | **In a new thread**: each request gets its own Discord thread and a one-line result in the channel. **In the channel**: the channel is one long thread. |
| **Anyone in servers** | Off: your agent answers only you. On: anyone who mentions the bot in a server, with their name on each message, and your agent knows the message isn't from you. Only you approve your agent's actions. To cap what others can send, turn on **Limit guests** in your agent's Settings → Permissions. |
| **DMs** | **Only me** (the default). **Pairing**: someone new who DMs the bot gets a code, and you approve or deny it in your [Inbox](/inbox) or on the bot's page; approved people can DM your agent, each in a thread of their own, and are listed under **Paired** with **Remove**. **Anyone**: anyone can DM the bot. **Off**: no DMs, yours included. Others' messages are marked as theirs, and only you approve your agent’s actions. |
| **Wait for quiet** | **Off**, **2s**, **5s** (the default), **15s** or **30s**. In a server, your agent waits until the conversation has been quiet that long, then answers everything said in the meantime at once. Each new message restarts the wait, up to four times the setting or a minute. DMs never wait. |
| **Approvals** | On: in your DMs with the bot. Off: only in your [Inbox](/inbox). |
| **Computers** | Which of your [computers](/computers) your agent may use. The choice applies everywhere your agent works, Discord included. |
| **Agent** | The bot's agent. When your current agent is another one, **Switch to <agent>** moves the bot to them. Switching agents starts new threads everywhere. |

## If the bot doesn't answer

Check **Health** on the bot's page first.

| symptom | fix |
|---|---|
| Answers only DMs and mentions | Turn on Message Content Intent in the developer portal, then paste the token again under **Token** on the bot's page. |
| No answer in a private channel | In the channel's settings, under **Permissions**, add the bot. |
| Can't open threads | Choose **Add to a server** again to grant Create Public Threads. |
| Sends text but no images | Give the bot **Attach Files** in that channel. |
| Disconnected | If you reset the token, paste the new one on the bot's page. |
