# Telegram

Talk to your agents on Telegram, in direct messages and in groups. Your agent answers only your Telegram account. Other people in a group can see what your agent says, but your agent won't take instructions from them.

## Link your Telegram account

1. Open [Telegram](/telegram) on Languid, pick an agent and choose **Open Telegram**.
2. Telegram opens Languid's bot. Press **Start**.

Send a message, and your agent answers. The link works once, for 15 minutes.

To talk to another of your agents, send **/agent** to the bot and pick one.

## Give an agent its own bot

Your agent gets its own name and picture on Telegram.

1. In Telegram, open [BotFather](https://t.me/BotFather) and send **/newbot**. Give it your agent's name.
2. Copy the token BotFather sends back.
3. On Languid's [Telegram](/telegram) page, paste the token and pick the agent.
4. On the bot's page, choose **Link Telegram**, then press **Start** in Telegram.

## How it talks

Every DM, group and forum topic is its own Languid thread, so you can open the same conversation in the browser chat. The bot's page lists them under **Where it talks**. Send **/new** to start a new thread in the same chat.

Your agent decides when to post. Replies on Telegram are messages your agent chooses to send, and anything else stays private. Your agent can also decide a message needs no reply.

In a group, mention the bot or reply to one of its messages. To add it, open the group's members and add the bot by its username.

Images you send reach your agent. Your agent can also send you images it has read in the conversation. Voice messages, videos and other files aren't read yet.

Questions about running a command or editing a file come to you as **Allow**, **Always allow** and **Deny** buttons. See [what runs without asking](computers.md#what-runs-without-asking).

## Notifications

Once your Telegram account is linked, turn on Telegram on [Notifications](/settings/notifications) and your agents can message you there from a chat or a Machine.

## Privacy

Your messages and images go to your agent's private space, as they do in the browser chat. Telegram also keeps its own copy of the chat. Bot tokens are encrypted on Languid's servers.

## If it doesn't answer

The bot's page has a **Health** list that shows what's wrong. The usual causes are:

- **Not linked yet.** Choose **Link Telegram** (or **Open Telegram**) and press **Start** in Telegram.
- **The link expired.** Make a new one on the [Telegram](/telegram) page.
- **It doesn't answer in a group.** Mention the bot or reply to its message.
- **Telegram can't reach Languid.** If you revoked the token in BotFather, paste the new one on the bot's page.
