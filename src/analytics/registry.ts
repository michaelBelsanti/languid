// The event registry: what an app may record, and the checks every event passes before it's kept.
//
// Prop types are closed (enum, int, bool, route, duration, version). There is no free-text type, so a
// prompt, a message or anything a person typed can't end up in an event, even by mistake. Nothing in
// this package knows about the app using it; the app hands it its event types and a namespace.

/** An error's message, for logs. */
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Does nothing: the default log. */
export const noop = (): void => undefined

export const PROP_TYPES = ['enum', 'int', 'bool', 'route', 'duration', 'version'] as const
export type PropKind = (typeof PROP_TYPES)[number]
export type PropType = { type: 'enum'; values: string[] } | { type: Exclude<PropKind, 'enum'> }
export type PropValue = string | number | boolean

export type EventClass = 'essential' | 'usage'
export type SubjectKind = 'did' | 'pseudonym' | 'none'

/** One registry entry (the eventType record, with props as a map). */
export interface EventType {
  /** Lowercase words joined by dots: signup.completed. Also the record key. */
  name: string
  description: string
  /** essential: always recorded, and disclosed. usage: only with the person's consent. */
  class: EventClass
  /** did is for essential events only; usage events use a pseudonym or none. */
  subject: SubjectKind
  props: Record<string, PropType>
  /** Days raw events are kept; rollups keep counts for good. */
  retentionDays: number
  /** The same event within five minutes is one entry with a count. */
  fold?: boolean
  /** Once per subject; repeats are dropped. */
  once?: boolean
  /** When recording began (ISO datetime). */
  since: string
}

/** The collections, under the app's namespace (ai.languid.analytics). */
export function collections(ns: string) {
  return {
    eventType: `${ns}.eventType`,
    eventBatch: `${ns}.eventBatch`,
    rollup: `${ns}.rollup`,
    firstSeen: `${ns}.firstSeen`,
    state: `${ns}.state`,
    consent: `${ns}.consent`,
  }
}
export type Collections = ReturnType<typeof collections>

// Names: lowercase words joined by dots or underscores (signup.completed, user_signed_up). A leading $
// is kept for the built-in types an app gets ($pageview), as PostHog names them.
const NAME = /^\$?[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,30}){0,3}$/
const PROP_NAME = /^[a-z][a-zA-Z0-9_]{0,31}$/
const ENUM_VALUE = /^[a-z0-9][a-z0-9_.-]{0,39}$/
const SEGMENT = '(?:[a-z][a-z0-9-]{0,23}|:[a-z][a-z0-9]{0,15})'
const ROUTE = new RegExp(`^/(?:${SEGMENT}(?:/${SEGMENT}){0,7})?$`)
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/

/** Problems with an event type's definition; empty when it's fine. */
export function definitionErrors(t: EventType): string[] {
  const out: string[] = []
  if (!NAME.test(t.name ?? '') || t.name.length > 64) out.push(`name "${t.name}" must be lowercase words joined by dots or underscores, at most 64 characters`)
  if (!t.description?.trim()) out.push(`${t.name}: needs a description`)
  if (t.class !== 'essential' && t.class !== 'usage') out.push(`${t.name}: class must be essential or usage`)
  if (!['did', 'pseudonym', 'none'].includes(t.subject)) out.push(`${t.name}: subject must be did, pseudonym or none`)
  if (t.class === 'usage' && t.subject === 'did') out.push(`${t.name}: usage events can't carry a DID; use pseudonym`)
  if (t.once && t.subject === 'none') out.push(`${t.name}: once needs a subject`)
  if (t.once && t.fold) out.push(`${t.name}: once and fold don't go together`)
  if (!Number.isInteger(t.retentionDays) || t.retentionDays < 1 || t.retentionDays > 3650) out.push(`${t.name}: retentionDays must be 1 to 3650`)
  if (!Number.isFinite(Date.parse(t.since))) out.push(`${t.name}: since must be a date`)
  const props = Object.entries(t.props ?? {})
  if (props.length > 8) out.push(`${t.name}: at most 8 props`)
  for (const [k, p] of props) {
    if (!PROP_NAME.test(k)) out.push(`${t.name}: prop name "${k}" must be a short camelCase or snake_case word`)
    if (!(PROP_TYPES as readonly string[]).includes(p?.type)) out.push(`${t.name}.${k}: type must be one of ${PROP_TYPES.join(', ')}`)
    if (p?.type === 'enum' && (!p.values?.length || p.values.length > 50 || !p.values.every((v) => ENUM_VALUE.test(v)))) out.push(`${t.name}.${k}: an enum needs 1 to 50 short lowercase values`)
  }
  return out
}

/** Why a prop value doesn't fit its type, or undefined when it does. */
export function propError(p: PropType, v: unknown): string | undefined {
  switch (p.type) {
    case 'enum':
      return typeof v === 'string' && p.values.includes(v) ? undefined : `must be one of ${p.values.join(', ')}`
    case 'int':
      return Number.isSafeInteger(v) ? undefined : 'must be an integer'
    case 'duration':
      return Number.isSafeInteger(v) && (v as number) >= 0 ? undefined : 'must be whole milliseconds'
    case 'bool':
      return typeof v === 'boolean' ? undefined : 'must be true or false'
    case 'route':
      return typeof v === 'string' && v.length <= 200 && ROUTE.test(v) ? undefined : 'must be a route template like /agents/:name'
    case 'version':
      return typeof v === 'string' && VERSION.test(v) ? undefined : 'must be a version or commit'
  }
}

/** An event type's name as a record key: a leading $ (not allowed in keys) becomes ~. */
export const rkeyOf = (name: string) => name.replace(/^\$/, '~')

/** The registry: event types by name, each checked once. */
export class Registry {
  private map: ReadonlyMap<string, EventType>
  constructor(types: EventType[]) {
    this.map = Registry.build(types)
  }

  private static build(types: EventType[]): Map<string, EventType> {
    const map = new Map<string, EventType>()
    for (const t of types) {
      const errors = definitionErrors(t)
      if (errors.length) throw new Error(`analytics: bad event type: ${errors.join('; ')}`)
      if (map.has(t.name)) throw new Error(`analytics: event type ${t.name} is defined twice`)
      map.set(t.name, t)
    }
    return map
  }

  get types(): ReadonlyMap<string, EventType> {
    return this.map
  }

  /** Swap in a new list of types (an app defined or removed one). Throws, changing nothing, if one is bad. */
  replace(types: EventType[]) {
    this.map = Registry.build(types)
  }

  get(name: string) {
    return this.types.get(name)
  }

  list(): EventType[] {
    return [...this.types.values()]
  }

  /** The props, checked against the type: unknown props, and values that don't fit, are refused. */
  check(name: string, props: Record<string, unknown>): { ok: true; type: EventType; props: Record<string, PropValue> } | { ok: false; reason: string } {
    const type = this.types.get(name)
    if (!type) return { ok: false, reason: `unknown event type ${name}` }
    const out: Record<string, PropValue> = {}
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v === undefined) continue
      const p = type.props[k]
      if (!p) return { ok: false, reason: `${name} has no prop ${k}` }
      const err = propError(p, v)
      if (err) return { ok: false, reason: `${name}.${k} ${err}` }
      out[k] = v as PropValue
    }
    return { ok: true, type, props: out }
  }
}

/** An event type as its eventType record: props as a list, keys in a fixed order so equal types compare equal. */
export function typeRecord(t: EventType): Record<string, unknown> {
  return {
    name: t.name,
    description: t.description,
    class: t.class,
    subject: t.subject,
    props: Object.entries(t.props).map(([name, p]) => (p.type === 'enum' ? { name, type: p.type, values: [...p.values] } : { name, type: p.type })),
    retentionDays: t.retentionDays,
    ...(t.fold ? { fold: true } : {}),
    ...(t.once ? { once: true } : {}),
    since: t.since,
  }
}
