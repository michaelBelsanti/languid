import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AgentStore, clearImageCache } from '../src/store.ts'
import { execute } from '../src/runner.ts'
import { MAX_IMAGE_BYTES } from '../src/images.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const message: any = { rkey: 'm1', value: { role: 'assistant', thread: 'thread', parts: [], createdAt: '2026-11-20T08:21:00Z' } }
const call: any = { rkey: 'c1', value: { thread: 'thread', message: 'm1', callId: 'read1', tool: 'read', index: 0, argumentsJson: '{}', createdAt: '2026-11-20T08:21:00Z' } }

function fixture(blobs = new Map<string, Buffer>()) {
  // A fixture is a fresh process: the image cache is the process's (src/store.ts), and these blob ids repeat.
  clearImageCache()
  let downloads = 0
  let uploads = 0
  const session: any = {
    did: 'did:plc:agent',
    async upload(method: string, data: Buffer, mimeType: string) {
      assert.equal(method, 'com.atproto.repo.uploadBlob')
      const cid = `blob-${++uploads}`
      blobs.set(cid, data)
      return { blob: { $type: 'blob', ref: { $link: cid }, mimeType, size: data.length } }
    },
    async download(method: string, args: any) {
      assert.equal(method, 'com.atproto.space.getBlob', 'images must be read from the private space, not the public repo')
      assert.equal(args.space, 'private')
      assert.equal(args.repo, session.did)
      downloads++
      const data = blobs.get(args.cid)
      if (!data) throw new Error('missing blob')
      return { data }
    },
  }
  const store = new AgentStore({} as any, { name: 'blip', agent: { did: session.did, handle: 'blip.test' }, space: 'private' } as any, session)
  store.repo.create = async (collection, _record, rkey) => ({ uri: `at://private/${collection}/${rkey}`, cid: 'record-cid' })
  store.messages = [structuredClone(message)]
  store.calls = [structuredClone(call)]
  ;(store as any).callsById.set('read1', store.calls[0])
  const result = () => store.compileMessages('thread').find((m) => m.role === 'toolResult')!
  return { store, result, blobs, downloads: () => downloads, uploads: () => uploads }
}

test('Discord sends a previously read image by private result reference, only from the same thread', async () => {
  const warm = fixture()
  await warm.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content: [{ type: 'image', mimeType: 'image/png', data: png }], isError: false, timestamp: 0 })
  const cold = fixture(warm.blobs)
  cold.store.results = structuredClone(warm.store.results)
  const attachment = `image:${cold.store.results[0].rkey}:1`
  const calls = (cold.store as any).callsById as Map<string, any>
  calls.set('post', { value: { thread: 'thread' } })
  calls.set('other', { value: { thread: 'other-thread' } })
  const sent: unknown[][] = []
  cold.store.messenger = { send: async (...args) => (sent.push(args), 'sent'), destinations: async () => '' }
  const send = (id: string, attachments: unknown, text = '') => cold.store.executeTool('send_message', id, { call_intention: 'Send a screenshot', text, attachments })
  assert.match((await send('other', [{ ref: attachment }])).text, /not found/)
  assert.match((await send('post', [{ ref: '/tmp/screenshot.png' }])).text, /not found/)
  assert.match((await send('post', [{ ref: attachment, filename: '../wrong.png' }])).text, /without folders/)
  assert.match((await send('post', [{ ref: attachment, filename: 'mockup.jpg' }])).text, /ending in \.png/)
  assert.match((await send('post', Array(5).fill({ ref: attachment }))).text, /at most 4/)
  assert.match((await send('post', [])).text, /Give text or an image/)
  assert.equal(cold.downloads(), 0, 'invalid sends do not fetch bytes')
  assert.equal(sent.length, 0, 'invalid sends never reach the connector')
  assert.deepEqual(await send('post', [{ ref: attachment }]), { text: 'sent', isError: false })
  assert.deepEqual(sent[0], ['blip', 'thread', '', undefined, [{ filename: 'image-1.png', mimeType: 'image/png', bytes: Uint8Array.from(Buffer.from(png, 'base64')) }]])
  assert.equal(cold.downloads(), 1, 'a cold send reads the private blob')
  const toolResult = cold.store.compileMessages('thread', true).find((m) => m.role === 'toolResult')!
  assert.deepEqual(toolResult.content, [
    { type: 'text', text: `Discord attachment reference for the following image: ${attachment}` },
    { type: 'image', mimeType: 'image/png', data: png },
  ])
  const withoutDiscord = cold.store.compileMessages('thread').find((m) => m.role === 'toolResult')!
  assert.deepEqual(withoutDiscord.content, [{ type: 'image', mimeType: 'image/png', data: png }])
})

test('runner PNG output survives persistence and Pi server-context reload, warm and cold', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'languid-tool-image-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'clipboard.png')
  await fs.writeFile(file, Buffer.from(png, 'base64'))
  const response = await execute({ tool: 'read', args: { path: file }, cwd: dir })
  assert.equal(response.isError, false)
  const image = response.content!.find((c) => c.type === 'image')!
  assert.equal(image.mimeType, 'image/png')
  assert.ok(image.data, 'runner returns real image bytes, not just a placeholder')
  const warm = fixture()
  await warm.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content: response.content as any, isError: false, timestamp: Date.now() })
  assert.equal(warm.uploads(), 1)
  assert.match(warm.store.results[0].value.output, /\[image\]/, 'text output stays readable for old clients')
  const persisted = JSON.stringify(warm.store.results[0].value)
  assert.ok(!persisted.includes(image.data!), 'records reference blobs instead of inline base64')
  assert.deepEqual(warm.result().content, response.content)

  const cold = fixture(warm.blobs)
  cold.store.results = structuredClone(warm.store.results)
  await cold.store.loadImages('thread')
  assert.equal(cold.downloads(), 1)
  assert.deepEqual(cold.result().content, response.content, 'server rebuild delivers an image block with bytes to Pi/model transport')
  await cold.store.loadImages('thread')
  assert.equal(cold.downloads(), 1, 'hydrated images are cached')
})

test('multimodal ordering, missing blobs, and old text-only records remain unambiguous', async () => {
  const warm = fixture()
  const content: any = [{ type: 'text', text: 'before' }, { type: 'image', mimeType: 'image/png', data: png }, { type: 'text', text: 'after' }]
  await warm.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content, isError: false, timestamp: 0 })
  assert.deepEqual(warm.result().content, content)
  const cold = fixture()
  cold.store.results = structuredClone(warm.store.results)
  await cold.store.loadImages('thread')
  assert.deepEqual(cold.result().content, [content[0], { type: 'text', text: '[an image returned by this tool is no longer available]' }, content[2]])
  delete cold.store.results[0].value.content
  assert.deepEqual(cold.result().content, [{ type: 'text', text: 'before\n[image]\nafter' }])
  cold.store.results = []
  assert.equal(cold.result().isError, true)
})

test('cold hydration rejects oversized blobs and ignores unrelated threads', async () => {
  const warm = fixture()
  await warm.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content: [{ type: 'image', mimeType: 'image/png', data: png }], isError: false, timestamp: 0 })
  const cold = fixture(warm.blobs)
  cold.store.results = structuredClone(warm.store.results)
  await cold.store.loadImages('other-thread')
  assert.equal(cold.downloads(), 0)
  const part = cold.store.results[0].value.content![0]
  assert.ok(part.type === 'image' && part.image)
  warm.blobs.set(part.image.ref.$link, Buffer.alloc(MAX_IMAGE_BYTES + 1))
  await cold.store.loadImages('thread')
  assert.equal(cold.downloads(), 1)
  assert.match((cold.result().content[0] as any).text, /no longer available/)
  part.size = MAX_IMAGE_BYTES + 1
  await cold.store.loadImages('thread')
  assert.equal(cold.downloads(), 1, 'known oversize is rejected before download')
})

test('text-only tool results need no image upload or migration', async () => {
  const f = fixture()
  await f.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content: [{ type: 'text', text: 'plain' }], isError: false, timestamp: 0 })
  assert.equal(f.uploads(), 0)
  assert.equal(f.store.results[0].value.content, undefined)
  assert.deepEqual(f.result().content, [{ type: 'text', text: 'plain' }])
})


test('tool images have bounded count, type, base64 and decoded size', async () => {
  const f = fixture()
  for (const image of [
    { mimeType: 'text/html', data: png },
    { mimeType: 'image/svg+xml', data: png },
    { mimeType: 'image/png', data: '!!!!' },
    { mimeType: 'image/png', data: '' },
    { mimeType: 'image/png', data: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64') },
  ]) {
    await f.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content: [image as any].map((p) => ({ type: 'image', ...p })), isError: false, timestamp: 0 })
    assert.equal(f.uploads(), 0, 'invalid bytes never reach blob storage')
    assert.match((f.store.results.at(-1)!.value.content![0] as any).text, /tool image omitted/)
  }
  const content: any = Array.from({ length: 5 }, () => ({ type: 'image', mimeType: 'image/png', data: png }))
  await f.store.persistToolResult('thread', { role: 'toolResult', toolCallId: 'read1', toolName: 'read', content, isError: false, timestamp: 0 })
  assert.equal(f.uploads(), 4)
  assert.equal(f.store.results.at(-1)!.value.content!.filter((p) => p.type === 'image').length, 4)
  assert.match((f.store.results.at(-1)!.value.content!.at(-1) as any).text, /too many images/)
})
