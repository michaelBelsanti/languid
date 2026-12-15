import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, type Message } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('image-only web messages reach the model and persist as private retrievable blobs', { skip: skipWithoutStack(up) }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-clipboard-'))
  process.env.LANGUID_HOME = home
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(4).toString('hex')
  await ensureOwner(state, `co${suffix}.test`)
  t.after(async () => {
    await deleteAccount(pds, state.owner!.did).catch(() => {})
    fs.rmSync(home, { recursive: true, force: true })
  })
  const entry = await createAgent(state, `clip${suffix}`)
  t.after(() => deleteAccount(pds, entry.agent.did).catch(() => {}))
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (_handle: string, state: string) => new URL(`https://pds.invalid/?state=${state}`),
    callback: async (params: URLSearchParams) => ({ did: state.owner!.did, state: params.get('state')! }),
    act: async () => { throw new Error('not used') },
    forget: async () => {},
  }
  const service = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models })
  await service.listen()
  t.after(() => service.close())
  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST', redirect: 'manual', headers: { origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ handle: state.owner!.handle }),
  })
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]
  const base = `${url}/agents/${entry.agent.handle}`
  const post = (body: unknown) => fetch(`${base}/send`, {
    method: 'POST', headers: { cookie, origin: url, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const images = [{ data, mimeType: 'image/png' }]
  assert.equal((await post({ text: '', images: [{ data, mimeType: 'text/html' }] })).status, 400)
  assert.equal((await post({ text: '', images: Array(5).fill(images[0]) })).status, 400)
  let seen: Message[] = []
  faux.setResponses([(context) => { seen = structuredClone(context.messages); return fauxAssistantMessage('A dot.') }])
  const response = await post({ text: '', images })
  assert.equal(response.status, 200)
  const sent = await response.json() as any
  let run: any
  await waitFor(async () => {
    run = await (await fetch(`${base}/runs/${sent.run}`, { headers: { cookie } })).json()
    return run.status !== 'running'
  }, { label: 'the run to finish' })
  assert.equal(run.status, 'done', run.error)
  const user = seen.findLast((m) => m.role === 'user')!
  assert.ok(Array.isArray(user.content))
  assert.deepEqual(user.content.find((p) => p.type === 'image'), { type: 'image', data, mimeType: 'image/png' })
  // cameron.stream redraws its optimistic image from getContext after a run.
  // A fresh service has the records but none of the in-memory image bytes.
  const expectedImage = { type: 'image', data, mimeType: 'image/png' }
  const contextImage = async (reader = client) => {
    const messages = await reader.getContext(sent.thread)
    const content = messages.findLast((m) => m.role === 'user')!.content
    assert.ok(Array.isArray(content))
    return content.find((p) => p.type === 'image')
  }
  assert.deepEqual(await contextImage(), expectedImage, 'warm context includes image')
  const coldService = createService({ host: '127.0.0.1', port: 0, token, oauth, models: async () => models })
  await coldService.listen()
  t.after(() => coldService.close())
  const coldClient = new LanguidClient(`http://127.0.0.1:${(coldService.server.address() as net.AddressInfo).port}`, token, entry.name)
  assert.deepEqual(await contextImage(coldClient), expectedImage, 'cold context fetches the private blob, not an unavailable placeholder')

  const html = await (await fetch(`${base}?thread=${sent.thread}`, { headers: { cookie } })).text()
  const src = html.match(/<div class="pics"><img src="([^"]+)"/)?.[1]
  assert.ok(src && /\/images\/b[a-z2-7]{50,}$/.test(src))
  const image = await fetch(url + src, { headers: { cookie } })
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(data, 'base64'))
  assert.notEqual((await fetch(url + src, { redirect: 'manual' })).status, 200, 'not readable while signed out')
  const cid = src.split('/').pop()!
  assert.equal((await fetch(`${pds}/xrpc/com.atproto.sync.getBlob?did=${entry.agent.did}&cid=${cid}`)).status, 400, 'not exposed through public sync')
})
