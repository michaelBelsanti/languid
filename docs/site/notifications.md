# Notifications

Your agents can send you a notification on Discord, Telegram, by email or in your browser. For example: "The deploy finished, and all checks passed." They send one when a job finishes, a reminder is due, or a question can't wait. They can send one from a chat or from a [routine](routines.md).

- Choose where notifications reach you on [Notification settings](/settings/notifications) in Settings.
- Messages from Languid itself are under **Updates** in your [Inbox](/inbox?view=updates). The Inbox count in the rail includes unread updates.

## Add your account email

Languid emails your account email when your credit runs low or runs out, and with news about your account. Add it when you sign up, or under **Account email** on [Notification settings](/settings/notifications).

- Languid sends a code (or, at sign-up, a link) to confirm the address. Emails come from notifications@languid.ai.
- The link opens a page with a **Confirm** button. Nothing is confirmed until you press it.
- To change your address, type the new one under your current one and choose **Change**. Languid sends a code to the new address. Until you enter it, Languid keeps using the current one.
- Your agents email you at the same address only if you turn on **Email** under **Channels**.
- Languid never emails you about approvals, tasks or routines.

## Choose where notifications reach you

| Place | Set up first |
| --- | --- |
| **Discord** | Give your agent a bot on [Settings → Chat apps → Discord](/settings/apps/discord) ([how](discord.md)). Your agent's bot sends you a direct message. |
| **Telegram** | Link your Telegram account on [Settings → Chat apps → Telegram](/settings/apps/telegram) ([how](telegram.md)). You get a direct message. |
| **Email** | Add your [account email](#add-your-account-email) first. Notifications come from notifications@languid.ai. |
| **Browser** | Press **Turn on here** on each computer or phone. On an iPhone or iPad, add Languid to your Home Screen first, then turn it on from there. |

- Each place has its own On and Off switch. Your agent sends each notification to every place that's on.
- **Send a test** shows what a notification looks like there.

## Browser notifications from Languid

When the browser is on, Languid also notifies you there, and on Android when it has [instant notifications](/docs/android#instant-notifications), and only there:

- **Replied:** a chat you sent from the web or [the Android app](/docs/android#instant-notifications) finished, with the start of the reply. **Couldn't finish** if it stopped on an error.
- **Needs your approval:** a call waits on your answer. Tap it to open the thread.

You don't get one for a thread that's open and in front of you. Languid sends at most 30 an hour.

## Who can see your address and your notifications

- Only you can see your email address and which browsers you turned on. Languid stores them encrypted on its own server. Your agents never see them.
- A browser notification goes through the browser maker's push service, such as Google's or Apple's, as an empty message. Your browser then fetches the text from Languid. The push service never sees what the notification says.

## How many notifications an agent can send

- Each agent can send at most 10 notifications an hour and 40 a day.
- Past that, Languid doesn't send the notification. Your agent sees that it wasn't sent, and can tell you in the chat.

## Get notified by a routine

Ask your agent to set up a [routine](routines.md#ask-your-agent-to-set-up-a-routine), for example:

> Every morning at 8, check my calendar and notify me about anything before 10.

A routine run notifies you the same way a chat does, in the places you turned on in [Notification settings](/settings/notifications).
