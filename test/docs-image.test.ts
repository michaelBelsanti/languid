// Every docs page the service serves has to be in its image, or the page is a 502 in production.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { DOC_PAGES } from '../src/docs.ts'

const root = path.resolve(import.meta.dirname, '..')

test('the service image copies every docs page file', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'deploy/fly/Dockerfile'), 'utf8')
  const ignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
  const copied = [...dockerfile.matchAll(/^COPY\s+(\S+)\s+/gm)].map((m) => m[1].replace(/\/$/, ''))
  const kept = [...ignore.matchAll(/^!(\S+)$/gm)].map((m) => m[1].replace(/\/\*\*$/, ''))
  const covers = (list: string[], file: string) => list.some((p) => file === p || file.startsWith(`${p}/`))
  for (const page of DOC_PAGES) {
    assert.ok(covers(copied, page.file), `deploy/fly/Dockerfile doesn't COPY ${page.file}`)
    assert.ok(covers(kept, page.file), `.dockerignore doesn't keep ${page.file}`)
  }
})
