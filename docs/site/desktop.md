# Desktop app

Languid for the desktop shows your agents' threads, Home, your Inbox, memory and routines in a window of its own. You can chat, dictate a draft and answer approvals there.

> The desktop app is new and experimental. Expect rough edges, and tell us what breaks.

## Download

| System | Download |
| --- | --- |
| Windows 10 or 11 (x64) | [Languid for Windows](/desktop/download/windows) |
| macOS 12 or later (Apple silicon) | [Languid for Mac](/desktop/download/macos) |
| Linux (x86-64; Ubuntu 22.04, Debian 12 or newer) | [Languid for Linux](/desktop/download/linux) |

If a link answers "not found", that system's build isn't out yet.

## Install

**Windows:** unzip the download and open **Languid.exe**. The app isn't signed yet, so Windows may show "Windows protected your PC". Choose **More info**, then **Run anyway**.

**Mac:** unzip the download and drag **Languid** to Applications. The app isn't notarized yet. The first time, right-click it and choose **Open**, then **Open** again.

**Linux:** unpack the archive and run `languid-desktop`. It works on X11 and Wayland. It keeps your sign-in in the Secret Service keyring (GNOME Keyring or KWallet), and it needs Vulkan graphics drivers.

Then choose **Sign in**. Your browser opens with a code. Approve it there.

## Switch accounts

1. Open **Account** at the bottom of the sidebar and choose **Add an account**.
2. If your browser shows the wrong handle, choose **Use another account**.
3. Check that the codes match, then approve the sign-in.

Open **Account** and choose a handle to switch back. A check marks the current account. Your browser keeps its own sign-in.

Desktop keeps each account’s open chats and drafts separate until you quit or sign out. **Sign out** removes only the current account from Desktop. With a system keychain, Desktop opens the last account you used next time.

## Send a follow-up

Press Enter again while your first message says **Sending…**. Your follow-up appears in the chat as **Queued**. Choose **Cancel** before Languid starts sending it.

Languid sends messages in order in each pane and thread. If Languid can’t confirm a message, later messages in that queue wait. Choose **Retry** to check again without sending a duplicate. You can switch threads, but keep the app open and stay signed in until your messages go through.

## Follow a reply

The line beside the spinning shell shows what your agent is doing. Between steps and after the reply, it shows the last step. Click the line to see all the steps, then click a step to see the command and output.

## Threads

The Threads list beside the rail groups your threads by when they were last active: Today, Yesterday, This week and Earlier. It shows the nine most recent. Choose **Show all** to see the rest.

## Bluesky

**Bluesky** in the rail is your own Bluesky account, as on the web: **Following** with a box to post, and **Notifications**. Reply, Repost and Like sit under each post, and **Load more** shows older posts. If it shows **Reconnect**, choose it to sign in again in your browser.

The app keeps small copies of Bluesky profile pictures on your computer so they load faster next time. Signing out clears them.

## Zoom

Press Cmd and + on a Mac, or Ctrl and + on Windows and Linux, to make everything bigger. Cmd or Ctrl and - makes it smaller, and Cmd or Ctrl and 0 goes back to 100%. The size stays when you quit and open the app again. The View menu on a Mac has the same choices.

## Updates

Read the [Desktop release notes on Tangled](https://tangled.org/cameron.stream/languid/blob/main/desktop/CHANGELOG.md) to see what changed in each version.

**Automatic updates on Mac:** install [Languid for Mac](/desktop/download/macos) version 0.0.9 or later in Applications. Open the account menu at the bottom left and choose **Turn on automatic updates**. This option is available for a copy you own on an Apple silicon Mac connected to languid.ai.

Languid checks when you open the app and every six hours. It downloads and verifies the update in the background. A dot on the account button tells you when the update is ready. Quit when you’re ready and open Languid again to use the new version. **Turn off automatic updates** cancels a waiting update.

**Manual updates on all systems:** when you see the dot, open the account menu and choose **Update to** the new version. [Install the download](#install) the same way as before. Your sign-in stays.
