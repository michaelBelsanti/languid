# Android

Languid for Android shows your agents' threads and your Inbox. It notifies you when an agent asks for your approval.

> The Android app is new and experimental. You install it from this page, since it isn't on Google Play.

You need Android 8 or later.

## Install the app

1. On your phone, open [languid.ai/android/languid.apk](/android/languid.apk) to download the app.
2. Open the downloaded file. The first time, Android asks to allow installs from your browser. Allow it, then choose **Install**.
3. Open Languid and choose **Sign in**. Your browser opens with a code. Approve it there.

If you run your own Languid, choose **Self-hosting?** before **Sign in** and enter its address.

To update, download and install the file again. Your sign-in stays.

## Threads and approvals

**Threads** has three tabs: **Active** (running, waiting on you or failed), **All** and **Archived**, grouped by day. The search looks through every thread's messages, archived ones too.

An open thread keeps itself current: messages and replies from your other devices and routines show up on their own. While the agent works, its steps stay open under what it has said so far. Messages you send meanwhile show as **Queued** until the agent reads them.

Under the last reply of a turn: thumbs up and down (each asks what was good, or what the agent should have done instead, and saves it for the agent to work on overnight), **Copy**, and **Correct**, which opens the reply on the web to write what it should have said. Code blocks have **Copy** and **Wrap**.

The **⋯** menu in a thread has **Rename**, **Archive** (with **Undo**), **Mark as good**, **Agent settings** on the web, and **Stop** while the agent works.

When your agent's replies are graded against its evals, a reply's grade shows beside **Copy**: the share of graders it passed. Tap it to see each grader, passed or not.

Under a reply, **N steps** opens the agent's work: each step's whole title, with the tool and computer under it. Tap a step to see what it ran and what came back.

In the Inbox, each approval request says when it was asked; tap it to open its thread, and **Details** to see what the call would run. **Done** lists the requests you answered lately, on any device, with your answer. An approval request has **Allow**, **Deny** and, when there's a rule to save, **Always allow**. If you've allowed the same thing several times, Always allow comes first. A request to publish a site has **Preview**, which opens the draft in your browser.

## Your agent's settings

Tap the account icon at the top right to open **Settings**. Under the agent you have open:

- **Model** picks the agent's model and, when the model offers it, how much it reasons.
- **Permissions** sets when the agent asks before acting: **Ask first**, **Auto** or **Allow all**.
- **Memory** lists the agent's files, pinned first. Tap one to read it. To edit memory, use **Edit on the web**.

## Notifications

After you sign in, Android asks whether Languid may send notifications. Allow it to get two kinds:

- **Approvals:** an agent asks for your approval. The notification shows the agent's name and what they ask, with **Allow** and **Deny**. Tap it to open that thread.
- **Finished replies:** a chat you started on your phone or on the web finishes while the app is in the background.

### Instant notifications

Install a UnifiedPush distributor, such as [ntfy](https://ntfy.sh), from F-Droid or Google Play and open it once. The next time you open Languid, it uses it, and notifications arrive as soon as they happen. Without one, the app checks about every 15 minutes.

To turn either kind off, tap the account icon at the top right to open **Settings**. To turn all of them off, use Android's settings for Languid, under **Approval requests**.

## Pictures and voice

In the message box, **+** takes a photo or adds up to four from your phone. The same menu has the agent's **Model** and **Permissions**, and picks which computer the thread works on. The microphone turns what you say into text in the box. Android asks for the camera or microphone the first time you use them.

## Share to Languid

Share text or a link from any app and choose **Languid**. A new thread opens for the agent you last had open, with the text in the box. Add to it and send.
