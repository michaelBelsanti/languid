// MCP elicitation (2026-07-28, client side): a server asks the owner for input mid-call, as an
// `elicitation/create` in a result's inputRequests (an input_required tools/call, or a task waiting
// on input). Languid never answers for the owner: the question goes to their Inbox as an approval
// request, and their answer goes back to the server (src/mcp-tasks.ts).
//
// This file checks what a server asks (only the flat form schemas and URLs the spec allows), draws
// the form, and turns what the owner submitted into the answer. Everything a server sends is
// untrusted: it is escaped where shown and never followed.

import { esc } from './web.ts'

export type ElicitAction = 'accept' | 'decline' | 'cancel'

/** One field of a form-mode question, as the spec allows it: primitives and enums only. */
export interface ElicitField {
  name: string
  title?: string
  description?: string
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'multi'
  format?: 'email' | 'uri' | 'date' | 'date-time'
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  options?: { value: string; label: string }[]
  default?: string | number | boolean | string[]
  required: boolean
}

export type Elicitation =
  | { mode: 'form'; message: string; fields: ElicitField[]; schema: string }
  | { mode: 'url'; message: string; url: string }

export const MAX_FIELDS = 20
const MAX_MESSAGE = 2000
const MAX_TEXT = 2000
const FORMATS = new Set(['email', 'uri', 'date', 'date-time'])

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

/** Enum options from `enum` (with optional enumNames) or `oneOf`/`anyOf` of { const, title }. */
function optionsOf(p: Record<string, unknown>): { value: string; label: string }[] | undefined {
  if (Array.isArray(p.enum)) {
    const names = Array.isArray(p.enumNames) ? p.enumNames : []
    return p.enum.filter((v): v is string => typeof v === 'string').slice(0, 100).map((v, i) => ({ value: v, label: text(names[i], 200) ?? v }))
  }
  const list = Array.isArray(p.oneOf) ? p.oneOf : Array.isArray(p.anyOf) ? p.anyOf : undefined
  if (!list) return undefined
  return list.flatMap((o) => {
    const c = obj(o)
    return c && typeof c.const === 'string' ? [{ value: c.const, label: text(c.title, 200) ?? c.const }] : []
  }).slice(0, 100)
}

/** The fields of a requestedSchema, or why it isn't one Languid can show. */
export function formFields(schema: unknown): ElicitField[] | string {
  const s = obj(schema)
  const props = obj(s?.properties)
  if (!s || s.type !== 'object' || !props) return 'the form has no fields'
  const required = new Set(Array.isArray(s.required) ? s.required.filter((r): r is string => typeof r === 'string') : [])
  const fields: ElicitField[] = []
  for (const [name, raw] of Object.entries(props)) {
    if (fields.length >= MAX_FIELDS) return `the form has more than ${MAX_FIELDS} fields`
    if (!/^[\w.-]{1,64}$/.test(name)) return 'a field has a name Languid can\'t show'
    const p = obj(raw)
    if (!p) return `field ${name} isn't a field`
    const base = { name, title: text(p.title, 200), description: text(p.description, 500), required: required.has(name) }
    let f: ElicitField
    if (p.type === 'string' && optionsOf(p)) {
      const options = optionsOf(p)!
      if (!options.length) return `field ${name} has no choices`
      f = { ...base, kind: 'enum', options, ...(typeof p.default === 'string' ? { default: p.default } : {}) }
    } else if (p.type === 'string') {
      const format = typeof p.format === 'string' && FORMATS.has(p.format) ? (p.format as ElicitField['format']) : undefined
      f = { ...base, kind: 'string', ...(format ? { format } : {}), minLength: num(p.minLength), maxLength: Math.min(num(p.maxLength) ?? MAX_TEXT, MAX_TEXT), ...(typeof p.default === 'string' ? { default: p.default.slice(0, MAX_TEXT) } : {}) }
    } else if (p.type === 'number' || p.type === 'integer') {
      f = { ...base, kind: p.type, minimum: num(p.minimum), maximum: num(p.maximum), ...(num(p.default) !== undefined ? { default: num(p.default) } : {}) }
    } else if (p.type === 'boolean') {
      f = { ...base, kind: 'boolean', ...(typeof p.default === 'boolean' ? { default: p.default } : {}) }
    } else if (p.type === 'array') {
      const options = optionsOf(obj(p.items) ?? {})
      if (!options?.length) return `field ${name} is a list Languid can't show`
      const def = Array.isArray(p.default) ? p.default.filter((v): v is string => typeof v === 'string') : undefined
      f = { ...base, kind: 'multi', options, minItems: num(p.minItems), maxItems: num(p.maxItems), ...(def ? { default: def } : {}) }
    } else return `field ${name} is a kind Languid can't show`
    fields.push(Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) as unknown as ElicitField)
  }
  return fields.length ? fields : 'the form has no fields'
}

/** An `elicitation/create` request from a server, checked; or why Languid can't ask it. */
export function readElicitation(req: unknown): Elicitation | { problem: string } {
  const r = obj(req)
  if (r?.method !== 'elicitation/create') return { problem: `the server asked for ${String(r?.method ?? 'something').slice(0, 60)}, which Languid doesn't do` }
  const p = obj(r.params) ?? {}
  const message = text(p.message, MAX_MESSAGE)
  if (!message) return { problem: 'the server asked a question with no message' }
  const mode = p.mode ?? 'form'
  if (mode === 'url') {
    let u: URL
    try {
      u = new URL(String(p.url))
    } catch {
      return { problem: 'the server asked you to open an address that isn\'t one' }
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.href.length > 2000) return { problem: 'the server asked you to open an address Languid won\'t show (only https)' }
    return { mode: 'url', message, url: u.href }
  }
  if (mode !== 'form') return { problem: `the server asked in a way Languid doesn't know (${String(mode).slice(0, 30)})` }
  const fields = formFields(p.requestedSchema)
  if (typeof fields === 'string') return { problem: fields }
  const schema = JSON.stringify(p.requestedSchema)
  if (schema.length > 20_000) return { problem: 'the form is too big to show' }
  return { mode: 'form', message, fields, schema }
}

/** The form's inputs, named `f.<field>`, for the Inbox. */
export function formHtml(fields: ElicitField[], idPrefix: string): string {
  return fields
    .map((f) => {
      const id = `${idPrefix}-${f.name}`
      const label = esc(f.title ?? f.name)
      const req = f.required ? ' required' : ''
      const hint = f.description ? `<span class="hint">${esc(f.description)}</span>` : ''
      const name = `f.${esc(f.name)}`
      if (f.kind === 'boolean') {
        return `<label class="check" for="${id}"><input type="checkbox" id="${id}" name="${name}" value="true"${f.default === true ? ' checked' : ''}> ${label}</label>${hint}`
      }
      if (f.kind === 'enum') {
        const opts = (f.required ? '' : '<option value=""></option>') + f.options!.map((o) => `<option value="${esc(o.value)}"${f.default === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
        return `<label for="${id}">${label}</label>${hint}<select id="${id}" name="${name}"${req}>${opts}</select>`
      }
      if (f.kind === 'multi') {
        const def = Array.isArray(f.default) ? f.default : []
        return `<fieldset><legend>${label}</legend>${hint}${f.options!.map((o, i) => `<label class="check" for="${id}-${i}"><input type="checkbox" id="${id}-${i}" name="${name}" value="${esc(o.value)}"${def.includes(o.value) ? ' checked' : ''}> ${esc(o.label)}</label>`).join('')}</fieldset>`
      }
      const type = f.kind === 'string' ? (f.format === 'email' ? 'email' : f.format === 'uri' ? 'url' : f.format === 'date' ? 'date' : 'text') : 'number'
      const attrs =
        (f.kind === 'string' ? `${f.minLength ? ` minlength="${f.minLength}"` : ''}${f.maxLength ? ` maxlength="${f.maxLength}"` : ''}` : '') +
        (f.kind === 'number' || f.kind === 'integer' ? `${f.minimum !== undefined ? ` min="${f.minimum}"` : ''}${f.maximum !== undefined ? ` max="${f.maximum}"` : ''} step="${f.kind === 'integer' ? 1 : 'any'}"` : '')
      const value = f.default !== undefined && !Array.isArray(f.default) ? ` value="${esc(String(f.default))}"` : ''
      const placeholder = f.format === 'date-time' ? ' placeholder="2026-12-01T09:00:00Z"' : ''
      return `<label for="${id}">${label}</label>${hint}<input type="${type}" id="${id}" name="${name}"${attrs}${value}${placeholder}${req}>`
    })
    .join('')
}

/** What the owner submitted, as the answer's content; or what's wrong with it. */
export function formContent(fields: ElicitField[], form: { get(k: string): string | null; getAll(k: string): string[] }): { content: Record<string, string | number | boolean | string[]> } | { problem: string } {
  const out: Record<string, string | number | boolean | string[]> = {}
  for (const f of fields) {
    const key = `f.${f.name}`
    const label = f.title ?? f.name
    if (f.kind === 'boolean') {
      out[f.name] = form.get(key) === 'true'
      continue
    }
    if (f.kind === 'multi') {
      const picked = [...new Set(form.getAll(key))]
      if (picked.some((v) => !f.options!.some((o) => o.value === v))) return { problem: `${label}: pick from the list` }
      if (f.required && !picked.length) return { problem: `${label} is required` }
      if (f.minItems !== undefined && picked.length < f.minItems) return { problem: `${label}: pick at least ${f.minItems}` }
      if (f.maxItems !== undefined && picked.length > f.maxItems) return { problem: `${label}: pick at most ${f.maxItems}` }
      if (picked.length || f.required) out[f.name] = picked
      continue
    }
    const raw = (form.get(key) ?? '').trim()
    if (!raw) {
      if (f.required) return { problem: `${label} is required` }
      continue
    }
    if (f.kind === 'enum') {
      if (!f.options!.some((o) => o.value === raw)) return { problem: `${label}: pick from the list` }
      out[f.name] = raw
    } else if (f.kind === 'number' || f.kind === 'integer') {
      const n = Number(raw)
      if (!Number.isFinite(n) || (f.kind === 'integer' && !Number.isInteger(n))) return { problem: `${label} must be a ${f.kind === 'integer' ? 'whole number' : 'number'}` }
      if (f.minimum !== undefined && n < f.minimum) return { problem: `${label} is at least ${f.minimum}` }
      if (f.maximum !== undefined && n > f.maximum) return { problem: `${label} is at most ${f.maximum}` }
      out[f.name] = n
    } else {
      if (raw.length > (f.maxLength ?? MAX_TEXT)) return { problem: `${label} is at most ${f.maxLength ?? MAX_TEXT} characters` }
      if (f.minLength !== undefined && raw.length < f.minLength) return { problem: `${label} is at least ${f.minLength} characters` }
      if (f.format === 'email' && !/^[^\s@]+@[^\s@]+$/.test(raw)) return { problem: `${label} must be an email address` }
      if (f.format === 'uri' && !URL.canParse(raw)) return { problem: `${label} must be a web address` }
      if (f.format === 'date-time' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) || Number.isNaN(Date.parse(raw)))) return { problem: `${label} must be a date and time like 2026-12-01T09:00:00Z` }
      out[f.name] = raw
    }
  }
  return { content: out }
}
