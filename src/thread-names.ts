// Thread names without temp file paths. Pasting an image in a terminal client puts its temp file's
// path in the message (/var/folders/…/T/pi-clipboard-….png, /tmp/…, C:\Users\…\Temp\…), which made
// thread lists show paths. Lists and auto-titling strip them; a message that was only such a path is
// named "Pasted image".

import { channelPost } from './channel-post.ts'

/** What a thread is called when its first message was only a pasted image. */
export const PASTED_IMAGE = 'Pasted image'

const TEMP_PATH = /(?<![^\s"'`(])["'`]?(?:(?:\/private)?\/var\/folders\/|\/tmp\/|[A-Za-z]:\\(?:[^\s"'`\\]+\\)*?(?:Temp|tmp)\\)[^\s"'`]*["'`]?/g

/** text without temp file paths, its spaces tidied. */
export function stripTempPaths(text: string): string {
  return text.replace(TEMP_PATH, ' ').replace(/\s+/g, ' ').trim()
}

/** Whether text had a temp file path in it. */
export function hasTempPath(text: string): boolean {
  TEMP_PATH.lastIndex = 0
  const yes = TEMP_PATH.test(text)
  TEMP_PATH.lastIndex = 0
  return yes
}

/**
 * What a chat-app turn says, in words: "Wolf: hi there" from the <channel_message> wrappers the agent
 * reads (src/channel-post.ts), never the markup, URIs or DIDs. Text without a wrapper comes back as it was.
 */
export function readableTurn(text: string): string {
  // Notes Languid adds for the agent (what changed in its prompt, how to answer) are never what was said.
  if (text.includes('<context_update>') || text.includes('<instructions>')) text = text.replace(/<(context_update|instructions)>[^]*?<\/\1>/g, ' ').trim()
  if (!text.includes('<channel_message ')) {
    // Any other wrapper an incoming turn comes in (a Tangled ticket, a group's conversation, a visitor note): its words only.
    return /^\s*<[a-z_]+(?:\s[^>]*)?>/.test(text) ? text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : text
  }
  const app = /<channel_message [^>]*\bapp="([a-z]+)"/.exec(text)?.[1]
  const post = channelPost(text, app ?? 'bluesky')
  if (!post) return text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  const words = post.text.replace(/\s+/g, ' ').trim()
  const who = post.author.name && post.author.name !== 'Someone' ? post.author.name : post.author.handle
  return who ? (words ? `${who}: ${words}` : `${who} on ${APP_NAMES[post.app] ?? post.app}`) : words
}

const APP_NAMES: Record<string, string> = { bluesky: 'Bluesky', delve: 'Delvetown', discord: 'Discord', telegram: 'Telegram', colibri: 'Colibri', tangled: 'Tangled' }
