import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readCapped, TooBig } from '../src/net-guard.ts'
import { discordFile } from '../src/discord/bots.ts'
import { sniffImage } from '../src/images.ts'

/** A body of `n` bytes in 64 KB chunks that never declares its length, and how many chunks were pulled. */
function stream(n: number) {
  const state = { pulled: 0 }
  let left = n
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (left <= 0) return c.close()
      const k = Math.min(left, 65536)
      left -= k
      state.pulled++
      c.enqueue(new Uint8Array(k))
    },
  })
  return { res: new Response(body), state }
}

test('readCapped stops reading a body once it passes the cap, and refuses a declared length over it', async () => {
  assert.equal((await readCapped(stream(100_000).res, 200_000)).byteLength, 100_000)
  const big = stream(50_000_000)
  await assert.rejects(readCapped(big.res, 1_000_000), TooBig)
  assert.ok(big.state.pulled < 40, `stopped early (${big.state.pulled} chunks read)`)
  await assert.rejects(readCapped(new Response('x', { headers: { 'content-length': '9999999' } }), 1000), TooBig)
})

test('Discord attachments come only from Discord’s CDN, capped as they stream; an image’s type is what its bytes say', async (t) => {
  const real = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = (async (u: URL | string, init: RequestInit) => {
    asked.push(String(u))
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal, 'a timeout')
    return String(u).endsWith('big.ogg') ? stream(20_000_000).res : new Response(new Uint8Array([0xff, 0xd8, 0xff, 0]))
  }) as typeof fetch
  t.after(() => (globalThis.fetch = real))
  for (const u of ['http://cdn.discordapp.com/a.png', 'https://evil.example/a.png', 'https://169.254.169.254/latest', 'https://cdn.discordapp.com:8443/a.png', 'https://cdn.discordapp.com.evil.example/a.png']) {
    await assert.rejects(discordFile(u, 1000, 1000), /not a Discord file URL/, u)
  }
  assert.deepEqual(asked, [])
  const jpeg = await discordFile('https://media.discordapp.net/a.png', 1000, 1000)
  assert.equal(sniffImage(jpeg), 'image/jpeg', 'declared png, but the bytes are a jpeg')
  await assert.rejects(discordFile('https://cdn.discordapp.com/big.ogg', 8_000_000, 1000), TooBig)
})
