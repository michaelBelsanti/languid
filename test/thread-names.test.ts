import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripTempPaths } from '../src/thread-names.ts'
import { suggestTitle } from '../src/auto-title.ts'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'

test("pasted images' temp paths leave thread names", () => {
  assert.equal(stripTempPaths('/var/folders/wl/abc123/T/pi-clipboard-ab7f11e3-42.png what is this'), 'what is this')
  assert.equal(stripTempPaths('look at "/private/var/folders/x/y/T/shot.png" please'), 'look at please')
  assert.equal(stripTempPaths('/tmp/pi-clipboard-1.png'), '')
  assert.equal(stripTempPaths('C:\\Users\\cam\\AppData\\Local\\Temp\\pi-clipboard-9.png fix it'), 'fix it')
  assert.equal(stripTempPaths('the /var log and ~/tmp/notes stay'), 'the /var log and ~/tmp/notes stay')
})

test('auto-titling skips a message that is only an image path, and titles the rest without it', async () => {
  const calls: string[] = []
  const models: any = {
    getModel: (provider: string, id: string) => ({ provider, id }),
    getAuth: async () => ({ source: 'test' }),
    streamSimple: (_m: any, context: any) => {
      calls.push(context.messages[0].content)
      return { result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: 'Billing page layout' }] }) }
    },
  }
  assert.equal(await suggestTitle(models, '/var/folders/wl/x/T/pi-clipboard-1.png'), undefined)
  assert.equal(calls.length, 0)
  assert.equal(await suggestTitle(models, '/var/folders/wl/x/T/pi-clipboard-1.png why is this off'), 'Billing page layout')
  assert.doesNotMatch(calls[0], /var\/folders/)
})

test("thread lists name pasted images and leave Machine runs' threads out", () => {
  const store: any = Object.create(AgentStore.prototype)
  const rec = (collection: string, rkey: string, value: any) => ({ collection, rkey, uri: `at://x/${collection}/${rkey}`, cid: 'c', value })
  const msg = (rkey: string, thread: string, role: string, text: string, at: string) => rec(NSID.message, rkey, { thread, role, parts: [{ type: 'text', text }], createdAt: at })
  store.threads = [
    rec(NSID.thread, 'a', { title: 'chat', createdAt: '2026-11-20T00:00:00Z' }),
    rec(NSID.thread, 'b', { title: 'Clipboard image /var/folders/x/T/a.png', named: true, autoTitled: true, createdAt: '2026-11-20T00:00:00Z' }),
    rec(NSID.thread, 'c', { title: 'machine wakeup', createdAt: '2026-11-20T00:00:00Z' }),
    rec(NSID.thread, 'd', { title: 'chat', createdAt: '2026-11-20T00:00:00Z' }),
  ]
  store.messages = [
    msg('1', 'a', 'user', '/var/folders/wl/x/T/pi-clipboard-1.png', '2026-11-20T01:00:00Z'),
    msg('2', 'b', 'user', '/tmp/pi-clipboard-2.png', '2026-11-20T02:00:00Z'),
    msg('3', 'c', 'user', 'Machine run (not an owner message)', '2026-11-20T03:00:00Z'),
    msg('4', 'd', 'user', '/tmp/shot.png why is the tag short', '2026-11-20T04:00:00Z'),
    msg('5', 'd', 'assistant', 'The tag is 22px.', '2026-11-20T04:01:00Z'),
  ]
  store.otherRecords = new Map([[NSID.wakeup, [rec(NSID.wakeup, 'w', { kind: 'machine', thread: 'c' })]]])
  const list = store.threadList()
  assert.deepEqual(list.map((t: any) => [t.rkey, t.name]), [['d', 'why is the tag short'], ['b', 'Pasted image'], ['a', 'Pasted image']])
  assert.deepEqual(store.threadList({ runs: true }).map((t: any) => t.rkey), ['d', 'c', 'b', 'a'])
  assert.equal(store.lastText('d'), 'The tag is 22px.')
  assert.equal(store.lastText('a'), '')
})
