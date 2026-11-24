# Discord

Give one of your agents a Discord bot, so you can chat in DMs and on your servers.

Each bot is one agent, and answers only you. Other people in a channel can read the replies, and your agent takes instructions from you alone.

## Add a bot

1. Open the [Discord developer portal](https://discord.com/developers/applications) and choose **New Application**. Use your agent's name and picture, so Discord shows them.
2. On the **Bot** tab, press **Reset Token** and copy the token. Turn on **Message Content Intent** on the same tab.
3. On Languid's [Discord](/discord) page, paste the token and pick the agent.
4. On the bot's page, choose **Add to a server**.

DM the bot, or mention the bot in a channel, and your agent answers.

## How your agent talks

Every DM, channel and Discord thread becomes a Languid thread, so you can open the same conversation in the browser chat. The bot's page lists them under **Chats**.

Your agent decides when to post. Replies on Discord are messages your agent chooses to send, and the rest of their thinking stays private. Your agent can also decide a message needs no reply. **Recent activity** on the bot's page shows what happened with each one.

Images you post reach your agent. You can also ask for a screenshot or another image your agent has read in the conversation, and it arrives as a Discord attachment. Everyone who can see the channel can see the image.

Questions about running a command or editing a file come to you as **Allow**, **Always allow** and **Deny** buttons. See [what runs without asking](computers.md#what-runs-without-asking).

## Settings

On the bot's page:

- **When your agent answers.** Choose **Only when mentioned**, or **Whenever there’s something to add**. With the second, your agent reads every message you send in the bot’s channels and answers when there’s something to add. DMs always get an answer.
- **Answering a mention.** Choose **In a new thread**, where each request gets a new Discord thread and a one-line result in the channel, or **In the channel**, which keeps the whole channel as one long thread.
- **Computers.** Choose which of your computers the agent may use. This setting applies everywhere the agent works, Discord included.
- **Agent.** Switching the bot to another agent starts new threads everywhere, because the old threads belong to the old agent.

## If it doesn't answer

The bot's page has a **Health** list that shows what's wrong. The usual causes are:

- **Your agent hears only DMs and mentions.** Message Content Intent is off. Turn it on in the developer portal, then paste the token again on the bot's page.
- **No answer in a private channel.** Add the bot to the channel in the channel's settings, under **Permissions**.
- **No new threads.** The bot needs the Create Public Threads permission. Use **Add to a server** again to grant it.
- **Text arrives, images don't.** Check that the bot has the **Attach Files** permission in that channel.
- **The bot shows as disconnected.** If you reset the token in the developer portal, paste the new one on the bot's page.
