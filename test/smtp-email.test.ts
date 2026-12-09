import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { comailConfig, sendEmail, SendError } from '../src/notify.ts'

/** A minimal SMTP server: accepts one message per connection, or rejects every recipient. */
async function fakeSmtp(opts: { rejectRcpt?: boolean } = {}) {
  const messages: string[] = []
  const server = net.createServer((sock) => {
    let data = false
    let body = ''
    let buf = ''
    sock.write('220 fake ESMTP\r\n')
    sock.on('data', (chunk) => {
      buf += chunk.toString()
      let i: number
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (data) {
          if (line === '.') { data = false; messages.push(body); sock.write('250 queued\r\n') } else body += `${line}\n`
          continue
        }
        const cmd = line.slice(0, 4).toUpperCase()
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 fake\r\n')
        else if (cmd === 'MAIL') sock.write('250 ok\r\n')
        else if (cmd === 'RCPT') sock.write(opts.rejectRcpt ? '550 no such user\r\n' : '250 ok\r\n')
        else if (cmd === 'DATA') { data = true; sock.write('354 go\r\n') }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end() }
        else sock.write('250 ok\r\n')
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as net.AddressInfo).port
  return { url: `smtp://127.0.0.1:${port}`, messages, close: () => new Promise((r) => server.close(r)) }
}

test('comail stays first; LANGUID_SMTP_URL sends when comail is not set', () => {
  const smtp = { LANGUID_SMTP_URL: 'smtp://u:p@mail.example.com:587' }
  assert.deepEqual(comailConfig({ ...smtp, COMAIL_API_KEY: 'k', COMAIL_DID: 'did:plc:x' }), { key: 'k', did: 'did:plc:x', from: 'notifications@languid.ai' })
  assert.deepEqual(comailConfig({ ...smtp, LANGUID_SELFHOST: '1', LANGUID_URL: 'https://agents.example.com' }), { smtp: smtp.LANGUID_SMTP_URL, from: 'notifications@agents.example.com' })
  assert.equal(comailConfig({ ...smtp, LANGUID_SMTP_FROM: 'me@example.org' })?.from, 'me@example.org')
  assert.equal(comailConfig({ ...smtp, LANGUID_SELFHOST: '1', LANGUID_URL: 'http://127.0.0.1:2590' }), undefined, 'no sender address, no email')
  assert.equal(comailConfig({ LANGUID_SMTP_URL: 'http://mail.example.com', LANGUID_SMTP_FROM: 'me@example.org' }), undefined)
})

test('an email goes out over SMTP, and a refused recipient is a SendError', async () => {
  const s = await fakeSmtp()
  try {
    await sendEmail({ smtp: s.url, from: 'notifications@agents.example.com' }, { to: 'owner@example.org', subject: 'Reset\r\nBcc: x@evil.test', text: 'Open the link.' })
    assert.equal(s.messages.length, 1)
    assert.match(s.messages[0], /^From: notifications@agents\.example\.com$/m)
    assert.match(s.messages[0], /^To: owner@example\.org$/m)
    assert.doesNotMatch(s.messages[0], /^Bcc:/m)
    assert.match(s.messages[0], /Open the link\./)
  } finally { await s.close() }
  const r = await fakeSmtp({ rejectRcpt: true })
  try {
    await assert.rejects(sendEmail({ smtp: r.url, from: 'a@example.com' }, { to: 'nobody@example.org', subject: 's', text: 't' }), SendError)
  } finally { await r.close() }
})
