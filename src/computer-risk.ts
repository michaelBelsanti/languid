// What connecting a computer exposes, said once and shown wherever a computer gets connected: the
// web (home, /computers), the CLI's setup and join prompts, and the docs. Tool calls and their
// results are records in the agent's space, so whatever an agent reads or runs is stored there.

/** The notice's title. */
export const RISK_TITLE = 'What your agents run is saved'

/** The notice, one sentence per entry. */
export const RISK_LINES = [
  'Languid saves every command your agents run on a connected computer, with the output, the files they read and the screenshots they take with desktop control.',
  "Only you and your agents belong to the private space that holds them. Nothing there is end-to-end encrypted, so Languid, whoever hosts your agents' accounts and your model provider can read it.",
  "Keep keys, passwords and files you wouldn't share with them out of your agents' reach.",
]

/** The notice in two short lines, for the terminal. */
export const RISK_SHORT = [
  'Languid saves commands, output, files read and screenshots in a private space.',
  'Not end-to-end encrypted: Languid, your PDS host and model provider can read it.',
]

/** The docs page that opens with this, for the terminal: short enough to read and type. */
export const RISK_DOCS_SHORT = '/docs/computers'

/** The docs section that says this at more length. */
export const RISK_DOCS = '/docs/computers#who-can-read-what-your-agents-do-on-a-computer'
