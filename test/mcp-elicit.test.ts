// MCP elicitation's checks (src/mcp-elicit.ts): only the flat forms and https links the spec
// allows, the Inbox form drawn escaped, and what the owner sends checked against the form.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formContent, formFields, formHtml, readElicitation, type ElicitField } from '../src/mcp-elicit.ts'

const schema = {
  type: 'object',
  properties: {
    name: { type: 'string', title: 'Name', minLength: 2 },
    email: { type: 'string', format: 'email' },
    age: { type: 'integer', minimum: 0, maximum: 150 },
    ok: { type: 'boolean', default: true },
    color: { type: 'string', oneOf: [{ const: 'r', title: 'Red' }, { const: 'g', title: 'Green' }] },
    tags: { type: 'array', items: { enum: ['a', 'b', 'c'] }, maxItems: 2 },
  },
  required: ['name', 'color'],
}

test('form schemas: primitives and enums only', () => {
  const fields = formFields(schema) as ElicitField[]
  assert.deepEqual(fields.map((f) => [f.name, f.kind, f.required]), [['name', 'string', true], ['email', 'string', false], ['age', 'integer', false], ['ok', 'boolean', false], ['color', 'enum', true], ['tags', 'multi', false]])
  assert.match(formFields({ type: 'object', properties: { deep: { type: 'object', properties: {} } } }) as string, /can't show/)
  assert.match(formFields({ type: 'object', properties: {} }) as string, /no fields/)
  assert.match(formFields({ type: 'object', properties: { 'bad name<': { type: 'string' } } }) as string, /name/)
})

test('requests: form and https URL modes; anything else is refused with a reason', () => {
  const f = readElicitation({ method: 'elicitation/create', params: { message: 'Who?', requestedSchema: schema } })
  assert.equal('mode' in f && f.mode, 'form')
  const u = readElicitation({ method: 'elicitation/create', params: { mode: 'url', message: 'Sign in', url: 'https://mcp.example/ui?x=1' } })
  assert.deepEqual(u, { mode: 'url', message: 'Sign in', url: 'https://mcp.example/ui?x=1' })
  assert.ok('problem' in readElicitation({ method: 'elicitation/create', params: { mode: 'url', message: 'x', url: 'javascript:alert(1)' } }))
  assert.ok('problem' in readElicitation({ method: 'elicitation/create', params: { mode: 'url', message: 'x', url: 'https://u:p@mcp.example/' } }))
  assert.ok('problem' in readElicitation({ method: 'sampling/createMessage', params: {} }))
  assert.ok('problem' in readElicitation({ method: 'elicitation/create', params: { requestedSchema: schema } }))
})

test('the form is escaped, and answers are checked against it', () => {
  const fields = formFields({ type: 'object', properties: { x: { type: 'string', title: '<img src=x onerror=alert(1)>', default: '"><script>' } } }) as ElicitField[]
  const html = formHtml(fields, 'ask-1')
  assert.ok(!html.includes('<img') && !html.includes('<script'))
  const all = formFields(schema) as ElicitField[]
  const sent = (o: Record<string, string | string[]>) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) q.append(`f.${k}`, x)
    return formContent(all, q)
  }
  assert.deepEqual(sent({ name: 'Ada', age: '36', ok: 'true', color: 'g', tags: ['a', 'c'] }), { content: { name: 'Ada', age: 36, ok: true, color: 'g', tags: ['a', 'c'] } })
  assert.match((sent({ color: 'g' }) as { problem: string }).problem, /Name is required/)
  assert.match((sent({ name: 'A', color: 'g' }) as { problem: string }).problem, /at least 2/)
  assert.match((sent({ name: 'Ada', color: 'blue' }) as { problem: string }).problem, /pick from the list/)
  assert.match((sent({ name: 'Ada', color: 'r', age: '1.5' }) as { problem: string }).problem, /whole number/)
  assert.match((sent({ name: 'Ada', color: 'r', email: 'nope' }) as { problem: string }).problem, /email/)
  assert.match((sent({ name: 'Ada', color: 'r', tags: ['a', 'b', 'c'] }) as { problem: string }).problem, /at most 2/)
})

test('the Inbox shows a server question as a form or a link, posting to /inbox', async () => {
  const { approvalsList } = await import('../src/inbox-page.ts')
  const base = { agent: 'scout', agentName: 'Scout', thread: 'th', tool: 'gh__login', arguments: '{}', mcp: { server: 'gh', tool: 'login', where: 'mcp.github.example' }, createdAt: new Date().toISOString() }
  const html = approvalsList(
    [
      { ...base, uri: 'at://x/ai.languid.approval.request/r1', elicitation: { mode: 'form', message: 'Your <b>login</b>?', schema: JSON.stringify({ type: 'object', properties: { name: { type: 'string', title: 'Login' } }, required: ['name'] }) } },
      { ...base, uri: 'at://x/ai.languid.approval.request/r2', elicitation: { mode: 'url', message: 'Finish signing in', url: 'https://auth.example/flow?id=1' } },
    ],
    { action: '/agents/scout/settings', now: Date.now() },
  )
  assert.ok(html.includes('Your &#60;b&#62;login&#60;/b&#62;?'))
  assert.ok(html.includes('name="f.name"') && html.includes(' required'))
  assert.equal((html.match(/action="\/inbox"/g) ?? []).length, 2)
  assert.ok(html.includes('value="accept"') && html.includes('value="decline"') && html.includes('value="cancel"'))
  assert.ok(html.includes('<b>auth.example</b>') && html.includes('href="https://auth.example/flow?id=1" target="_blank" rel="noopener noreferrer"'))
})
