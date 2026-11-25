// formPage (src/routes/form-page.ts): GET renders, POST dispatches by `action`, the checks in between.
import assert from 'node:assert/strict'
import type http from 'node:http'
import { test } from 'node:test'
import type { Page } from '../src/web.ts'
import { FORM_PAGE_MAX_BODY, type FormPage, formPage } from '../src/routes/form-page.ts'
import type { PageCtx } from '../src/routes/ctx.ts'

const ORIGIN = 'https://languid.test'

function harness(o: { method: string; origin?: string; type?: string; body?: string }) {
  const pages: Page[] = []
  const reads: number[] = []
  const ctx = {
    logins: { sameOrigin: (h: string | undefined) => h === ORIGIN },
    readText: async (_req: http.IncomingMessage, max: number) => {
      reads.push(max)
      return o.body ?? ''
    },
    writePage: (_req: http.IncomingMessage, _res: http.ServerResponse, p: Page) => {
      pages.push(p)
    },
  } as unknown as Pick<PageCtx, 'logins' | 'readText' | 'writePage'>
  const headers: http.IncomingHttpHeaders = { ...(o.origin ? { origin: o.origin } : {}), ...(o.type ? { 'content-type': o.type } : {}) }
  const req = { method: o.method, headers } as http.IncomingMessage
  const res = {} as http.ServerResponse
  return { ctx, req, res, pages, reads }
}

function spec(calls: string[], over: Partial<FormPage> = {}): FormPage {
  return {
    actions: {
      save: (form) => calls.push(`save:${form.get('name')}`),
      boom: () => {
        throw new Error('nope')
      },
    },
    otherwise: (_form, action) => calls.push(`otherwise:${action}`),
    render: () => calls.push('render'),
    otherMethods: 'Use the form on the page.',
    ...over,
  }
}

const FORM = 'application/x-www-form-urlencoded'

test('GET and HEAD render', async () => {
  for (const method of ['GET', 'HEAD']) {
    const calls: string[] = []
    const h = harness({ method })
    await formPage(h.ctx, h.req, h.res, spec(calls))
    assert.deepEqual(calls, ['render'])
    assert.equal(h.pages.length, 0)
  }
})

test('other methods get a 405 with the page’s line, and nothing runs', async () => {
  const calls: string[] = []
  const h = harness({ method: 'PUT', origin: ORIGIN, type: FORM, body: 'action=save' })
  await formPage(h.ctx, h.req, h.res, spec(calls))
  assert.deepEqual(calls, [])
  assert.equal(h.pages[0].status, 405)
  assert.match(h.pages[0].body, /<p>Use the form on the page\.<\/p>/)
})

test('POST from another origin is a 403 before the body is read', async () => {
  const calls: string[] = []
  const h = harness({ method: 'POST', origin: 'https://evil.test', type: FORM, body: 'action=save' })
  await formPage(h.ctx, h.req, h.res, spec(calls))
  assert.deepEqual(calls, [])
  assert.deepEqual(h.reads, [])
  assert.equal(h.pages[0].status, 403)
})

test('POST that is not a form is a 400', async () => {
  const calls: string[] = []
  const h = harness({ method: 'POST', origin: ORIGIN, type: 'application/json', body: '{"action":"save"}' })
  await formPage(h.ctx, h.req, h.res, spec(calls))
  assert.deepEqual(calls, [])
  assert.equal(h.pages[0].status, 400)
})

test('POST runs the named action with the form, reading at most maxBody', async () => {
  const calls: string[] = []
  const h = harness({ method: 'POST', origin: ORIGIN, type: `${FORM}; charset=utf-8`, body: 'action=save&name=a+b' })
  await formPage(h.ctx, h.req, h.res, spec(calls))
  assert.deepEqual(calls, ['save:a b'])
  assert.deepEqual(h.reads, [FORM_PAGE_MAX_BODY])
  const big = harness({ method: 'POST', origin: ORIGIN, type: FORM, body: 'action=save' })
  await formPage(big.ctx, big.req, big.res, spec([], { maxBody: 64 * 1024 }))
  assert.deepEqual(big.reads, [64 * 1024])
})

test('no action, an unknown one, or an inherited key goes to otherwise', async () => {
  for (const [body, action] of [['', null], ['action=zap', 'zap'], ['action=constructor', 'constructor'], ['action=toString', 'toString']] as const) {
    const calls: string[] = []
    const h = harness({ method: 'POST', origin: ORIGIN, type: FORM, body })
    await formPage(h.ctx, h.req, h.res, spec(calls))
    assert.deepEqual(calls, [`otherwise:${action}`])
  }
})

test('a throwing action goes to onError with its name; without onError it propagates', async () => {
  const calls: string[] = []
  const h = harness({ method: 'POST', origin: ORIGIN, type: FORM, body: 'action=boom' })
  await formPage(h.ctx, h.req, h.res, spec(calls, { onError: (e, action) => calls.push(`error:${action}:${(e as Error).message}`) }))
  assert.deepEqual(calls, ['error:boom:nope'])
  const bare = harness({ method: 'POST', origin: ORIGIN, type: FORM, body: 'action=boom' })
  await assert.rejects(() => Promise.resolve(formPage(bare.ctx, bare.req, bare.res, spec([]))), /nope/)
})

test('an async action that rejects also reaches onError', async () => {
  const calls: string[] = []
  const h = harness({ method: 'POST', origin: ORIGIN, type: FORM, body: 'action=later' })
  await formPage(h.ctx, h.req, h.res, spec(calls, {
    actions: { later: async () => Promise.reject(new Error('late')) },
    onError: (e) => calls.push(`error:${(e as Error).message}`),
  }))
  assert.deepEqual(calls, ['error:late'])
})
