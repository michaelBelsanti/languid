// Thread names without temp file paths. Pasting an image in a terminal client puts its temp file's
// path in the message (/var/folders/…/T/pi-clipboard-….png, /tmp/…, C:\Users\…\Temp\…), which made
// thread lists show paths. Lists and auto-titling strip them; a message that was only such a path is
// named "Pasted image".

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
