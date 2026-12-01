// Spaces API drift: every com.atproto.space.* / com.atproto.memberspace.* method our code calls must
// exist on the pinned PDS. The Spaces alpha renamed methods between builds, and a missing one only
// shows up at runtime. Against the dev stack (./dev/stack up), which pins the same image as hosted.
// See docs/context/spaces-compat.md.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

/** Record types in the Spaces namespaces: named in src/ but not methods. And methods Languid answers rather than calls (a space host notifies the syncers registered with it: src/groups-service.ts). */
const TYPES = new Set(['com.atproto.memberspace.policy', 'com.atproto.space.notifySpaceUpdate', 'com.atproto.space.confirmRegistration'])

/** Every Spaces method named (quoted) anywhere in src/. */
function calledMethods(): string[] {
  const root = path.join(import.meta.dirname, '..', 'src')
  const found = new Set<string>()
  for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue
    const text = fs.readFileSync(path.join(root, f), 'utf8')
    for (const m of text.matchAll(/['"`](com\.atproto\.(?:space|memberspace)\.[a-zA-Z]+)['"`]/g)) if (!TYPES.has(m[1])) found.add(m[1])
  }
  return [...found].sort()
}

test('the code names Spaces methods (the scan works)', () => {
  const methods = calledMethods()
  assert.ok(methods.includes('com.atproto.space.createSpace'), methods.join(', '))
  assert.ok(methods.length >= 10, methods.join(', '))
})

test('every Spaces method we call exists on the pinned PDS', { skip: skipWithoutStack(up) }, async () => {
  // Unauthenticated GET. A method the PDS has answers 400 (wrong verb, missing params) or 401. One it
  // lacks, it tries to proxy to an AppView: "No service configured for <nsid>" (or 501 elsewhere).
  const absent = async (nsid: string) => {
    const r = await fetch(`${pds}/xrpc/${nsid}`)
    const body = await r.json().catch(() => ({}))
    const lacks = r.status === 501 || r.status === 404 || body?.error === 'MethodNotImplemented' || /No service configured/.test(body?.message ?? '')
    return lacks ? `${nsid} (${r.status} ${body?.message ?? body?.error ?? ''})` : undefined
  }
  // The probe must tell a missing method apart, or this test passes for nothing.
  assert.ok(await absent('com.atproto.space.noSuchMethodLanguidProbe'), 'a made-up method should read as missing')
  const missing: string[] = []
  for (const nsid of calledMethods()) {
    const m = await absent(nsid)
    if (m) missing.push(m)
  }
  assert.deepEqual(missing, [], `The pinned PDS lacks Spaces methods the code calls. Update docs/context/spaces-compat.md and the code:\n${missing.join('\n')}`)
})
