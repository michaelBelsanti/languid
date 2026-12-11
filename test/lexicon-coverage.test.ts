// Every XRPC method the service answers and every collection it writes has a lexicon in lexicons/, so the method
// reference (/docs/reference) and the published schemas cover the whole API. A method's lexicon type matches the
// table it's served from: `queries` are query, `procedures` are procedure.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Lexicons, type LexiconDoc } from '@atproto/lexicon'
import { NSID } from '../src/records.ts'

const root = path.resolve(import.meta.dirname, '..')
const docs = new Map<string, LexiconDoc>(
  fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => {
    const d = JSON.parse(fs.readFileSync(path.join(root, 'lexicons', f), 'utf8')) as LexiconDoc
    return [d.id, d] as const
  }),
)

/** Names kept only so older clients keep working: each answers as the method named here, whose lexicon covers it. */
const OLD_NAMES: Record<string, string> = {
  'ai.languid.machine.list': 'ai.languid.computer.list',
  'ai.languid.machine.invite': 'ai.languid.computer.invite',
  'ai.languid.machine.attach': 'ai.languid.computer.attach',
  'ai.languid.machine.remove': 'ai.languid.computer.remove',
  'ai.languid.machine.listMachines': 'ai.languid.routines.list',
  'ai.languid.machine.create': 'ai.languid.routines.create',
  'ai.languid.machine.update': 'ai.languid.routines.update',
  'ai.languid.machine.delete': 'ai.languid.routines.delete',
  'ai.languid.wakeups.list': 'ai.languid.routines.list',
  'ai.languid.wakeups.create': 'ai.languid.routines.create',
  'ai.languid.wakeups.update': 'ai.languid.routines.update',
  'ai.languid.wakeups.delete': 'ai.languid.routines.delete',
}

/** Methods whose name is also a record collection's, so the record's lexicon has the name: they have none of their own. */
const RECORD_NAMED = new Set(['ai.languid.eval.fix', 'ai.languid.eval.sleep'])

/** Collections with no lexicon file, and why. */
const NO_FILE: Record<string, string> = {
  'ai.languid.agent.profile': 'no longer written; old copies are deleted',
  'ai.languid.machine.node': "the old name of ai.languid.computer.node; records move when the agent is opened",
  'ai.languid.space.agent': 'a space type: src/records.ts builds its declaration and the service publishes it',
  'ai.languid.space.owner': 'a space type, published by the service',
  'ai.languid.space.telemetry': 'a space type, published by the service',
  'ai.languid.space.train': 'a space type, published by the service',
}

test('the lexicons load together', () => {
  assert.doesNotThrow(() => new Lexicons([...docs.values()]))
})

test('every method the service answers has a lexicon of the right type', async () => {
  process.env.LANGUID_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), 'languid-lex-cov-'))
  const { createService } = await import('../src/server.ts')
  const { queries, procedures } = createService({ host: '127.0.0.1', port: 0, token: 'x' }).xrpcMethods()
  const problems: string[] = []
  for (const [list, type] of [[queries, 'query'], [procedures, 'procedure']] as const) {
    for (const nsid of list.filter((n) => n.startsWith('ai.languid.'))) {
      if (RECORD_NAMED.has(nsid)) {
        if (docs.get(nsid)?.defs.main?.type !== 'record') problems.push(`${nsid} is no longer a record's name: give the method its own lexicon`)
        continue
      }
      const covered = OLD_NAMES[nsid] ?? nsid
      const main = docs.get(covered)?.defs.main
      if (!main) problems.push(`${nsid}: no lexicons/${covered}.json`)
      else if (main.type !== type) problems.push(`${nsid}: served as a ${type}, but its lexicon says ${main.type}`)
    }
  }
  for (const [old, now] of Object.entries(OLD_NAMES)) if (![...queries, ...procedures].includes(old)) problems.push(`${old} isn't served any more: take it out of OLD_NAMES (was ${now})`)
  assert.deepEqual(problems, [])
})

test('every collection in src/records.ts has a record lexicon', () => {
  const problems: string[] = []
  for (const nsid of Object.values(NSID)) {
    if (NO_FILE[nsid as string]) continue
    const main = docs.get(nsid)?.defs.main
    if (!main) problems.push(`${nsid}: no lexicons/${nsid}.json`)
    else if (main.type !== 'record') problems.push(`${nsid}: its lexicon is a ${main.type}, not a record`)
  }
  assert.deepEqual(problems, [])
})

test('no permission set Languid publishes for apps lets them write approval answers (Cameron, 2026-12-11: never bundle it)', () => {
  // Apps answer through ai.languid.approval.answer, which limits what an app may approve.
  const bundled = [...docs.values()]
    .filter((d) => (d.defs.main as { type?: string } | undefined)?.type === 'permission-set')
    .filter((d) => JSON.stringify(d.defs.main).includes('ai.languid.tool.approval'))
    .map((d) => d.id)
  assert.deepEqual(bundled, [])
})

