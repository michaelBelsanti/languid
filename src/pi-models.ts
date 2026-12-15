// The service's models for each agent, as pi-languid last saw them. pi restores a resumed session's
// model before session_start attaches to the service, so the "languid" provider has to offer that
// model already: without it pi warned "Could not restore model languid/…" and fell back to one of its
// own, though attach then switched back to the agent's model.

import fs from 'node:fs'
import path from 'node:path'
import type { ServiceModel } from './client.ts'
import { home } from './state.ts'
import { writeFileAtomic } from './durable.ts'
import { dropped } from './dropped.ts'

const file = () => path.join(home(), 'pi-models.json')

function readAll(): Record<string, ServiceModel[]> {
  try {
    const all = JSON.parse(fs.readFileSync(file(), 'utf8'))
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {}
  } catch {
    return {}
  }
}

/** The models attach last registered for `agent`; none when it never attached here or the file is unreadable. */
export function savedModels(agent: string): ServiceModel[] {
  const models = readAll()[agent]
  return Array.isArray(models) ? models.filter((m) => m && typeof m.provider === 'string' && typeof m.id === 'string') : []
}

/** Remember the models attach registered for `agent`. Never throws: losing the list only brings the warning back. */
export function saveModels(agent: string, models: ServiceModel[]) {
  try {
    const all = readAll()
    all[agent] = models
    fs.mkdirSync(home(), { recursive: true, mode: 0o700 })
    writeFileAtomic(file(), JSON.stringify(all))
  } catch (e) {
    dropped('Unwritable home: the next resume warns again, nothing worse', e)
  }
}

/** The agent named by pi's --languid flag ('' when the flag has no value), or undefined without the flag. */
export function languidFlag(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--languid=')) return a.slice('--languid='.length)
    if (a === '--languid') return argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[i + 1] : ''
  }
  return undefined
}
