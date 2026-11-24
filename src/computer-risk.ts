// What connecting a computer exposes, said once and shown wherever a computer gets connected: the
// web (home, /computers), the CLI's setup and join prompts, and the docs. Tool calls and their
// results are records in the agent's space, so whatever an agent reads or runs is stored there.

/** The notice's title. */
export const RISK_TITLE = 'What your agents run is saved'

/** The notice, one sentence per entry. */
export const RISK_LINES = [
  'Every command an agent runs on a connected computer, its output, the contents of files it reads, and screenshots it takes with desktop control are saved as records on its PDS.',
  "Those records are in a private space that only you and the agent belong to, but they aren't end-to-end encrypted: the PDS operator and Languid can read them, and your model provider sees them.",
  "Keep keys, passwords and files you wouldn't share with them out of your agents' reach.",
]

/** The docs section that says this at more length. */
export const RISK_DOCS = '/docs/computers#what-gets-saved'
