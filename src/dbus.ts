// A small D-Bus client for the session bus: enough to put Languid in a Linux tray (src/tray.ts)
// without a native module. It speaks the wire protocol directly: EXTERNAL auth over the bus's unix
// socket, little-endian messages, method calls and replies, signals, and objects exported with
// their properties. It reads big-endian messages too. No unix fd passing.
//
// Values: basic types are numbers, bigints (x, t), booleans and strings; `ay` is a Buffer; arrays
// are arrays; structs are arrays of their fields; dicts are objects (read and written) or arrays of
// [key, value] (written); variants are Variant.
import net from 'node:net'
import { processEnv } from './config.ts'

export class Variant {
  readonly sig: string
  readonly value: unknown
  constructor(sig: string, value: unknown) {
    this.sig = sig
    this.value = value
  }
}
export const variant = (sig: string, value: unknown) => new Variant(sig, value)

export class DBusError extends Error {
  readonly type: string
  constructor(type: string, message: string) {
    super(message)
    this.name = 'DBusError'
    this.type = type
  }
}

/** The end (exclusive) of the single complete type starting at sig[i]. */
function typeEnd(sig: string, i: number): number {
  const c = sig[i]
  if (c === 'a') return typeEnd(sig, i + 1)
  if (c === '(' || c === '{') {
    const close = c === '(' ? ')' : '}'
    let j = i + 1
    while (sig[j] !== close) {
      if (j >= sig.length) throw new Error(`bad D-Bus signature: ${sig}`)
      j = typeEnd(sig, j)
    }
    return j + 1
  }
  if (!c || !'ybnqiuxtdsogvh'.includes(c)) throw new Error(`bad D-Bus signature: ${sig}`)
  return i + 1
}

/** A signature's complete types: "sa{sv}as" is ["s", "a{sv}", "as"]. */
export function splitSignature(sig: string): string[] {
  const out: string[] = []
  for (let i = 0; i < sig.length; ) {
    const end = typeEnd(sig, i)
    out.push(sig.slice(i, end))
    i = end
  }
  return out
}

const ALIGN: Record<string, number> = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, '(': 8, '{': 8, v: 1, h: 4 }

/** Writes values little-endian. Offsets count from the start of the writer, which starts 8-aligned. */
export class Writer {
  private buf = Buffer.alloc(256)
  len = 0

  private room(n: number) {
    if (this.len + n <= this.buf.length) return
    const next = Buffer.alloc(Math.max(this.buf.length * 2, this.len + n))
    this.buf.copy(next, 0, 0, this.len)
    this.buf = next
  }
  align(n: number) {
    const pad = (n - (this.len % n)) % n
    this.room(pad)
    this.buf.fill(0, this.len, this.len + pad)
    this.len += pad
  }
  private bytes(b: Buffer) {
    this.room(b.length)
    b.copy(this.buf, this.len)
    this.len += b.length
  }
  private u32(n: number) {
    this.align(4)
    this.room(4)
    this.buf.writeUInt32LE(n >>> 0, this.len)
    this.len += 4
  }

  write(sig: string, val: any): void {
    const c = sig[0]
    switch (c) {
      case 'y':
        this.room(1)
        this.buf[this.len++] = Number(val) & 0xff
        return
      case 'b':
        return this.u32(val ? 1 : 0)
      case 'n':
      case 'q':
        this.align(2)
        this.room(2)
        if (c === 'n') this.buf.writeInt16LE(Number(val), this.len)
        else this.buf.writeUInt16LE(Number(val), this.len)
        this.len += 2
        return
      case 'i':
        this.align(4)
        this.room(4)
        this.buf.writeInt32LE(Number(val), this.len)
        this.len += 4
        return
      case 'u':
      case 'h':
        return this.u32(Number(val))
      case 'x':
      case 't':
        this.align(8)
        this.room(8)
        if (c === 'x') this.buf.writeBigInt64LE(BigInt(val), this.len)
        else this.buf.writeBigUInt64LE(BigInt(val), this.len)
        this.len += 8
        return
      case 'd':
        this.align(8)
        this.room(8)
        this.buf.writeDoubleLE(Number(val), this.len)
        this.len += 8
        return
      case 's':
      case 'o': {
        const b = Buffer.from(String(val), 'utf8')
        this.u32(b.length)
        this.bytes(b)
        this.bytes(Buffer.of(0))
        return
      }
      case 'g': {
        const b = Buffer.from(String(val), 'utf8')
        this.write('y', b.length)
        this.bytes(b)
        this.bytes(Buffer.of(0))
        return
      }
      case 'v': {
        if (!(val instanceof Variant)) throw new Error('a D-Bus variant must be a Variant')
        this.write('g', val.sig)
        return this.write(val.sig, val.value)
      }
      case 'a': {
        const elem = sig.slice(1)
        this.u32(0)
        const at = this.len - 4
        this.align(ALIGN[elem[0]])
        const start = this.len
        if (elem === 'y') this.bytes(Buffer.isBuffer(val) ? val : Buffer.from(val))
        else {
          const items = elem[0] === '{' && !Array.isArray(val) ? Object.entries(val ?? {}) : (val ?? [])
          for (const item of items) this.write(elem, item)
        }
        this.buf.writeUInt32LE(this.len - start, at)
        return
      }
      case '(':
      case '{': {
        this.align(8)
        const types = splitSignature(sig.slice(1, -1))
        types.forEach((t, k) => this.write(t, val[k]))
        return
      }
    }
    throw new Error(`can't write D-Bus type ${sig}`)
  }

  writeAll(signature: string, values: unknown[]) {
    splitSignature(signature).forEach((t, k) => this.write(t, values[k]))
  }

  done(): Buffer {
    return this.buf.subarray(0, this.len)
  }
}

/** Reads values; `base` is the buffer offset alignment counts from (the message start). */
/** The spec's limits: a message is at most 128 MiB, an array 64 MiB, and types nest 64 deep. */
export const MAX_MESSAGE = 128 * 1024 * 1024
const MAX_ARRAY = 64 * 1024 * 1024
const MAX_DEPTH = 64

export class Reader {
  pos: number
  private buf: Buffer
  private base: number
  private le: boolean
  private depth = 0
  constructor(buf: Buffer, pos = 0, littleEndian = true, base = 0) {
    this.buf = buf
    this.pos = pos
    this.le = littleEndian
    this.base = base
  }
  private align(n: number) {
    this.pos += (n - ((this.pos - this.base) % n)) % n
  }
  private u32(): number {
    this.align(4)
    const n = this.le ? this.buf.readUInt32LE(this.pos) : this.buf.readUInt32BE(this.pos)
    this.pos += 4
    return n
  }
  /** Refuse a value that would run past the end of the message. */
  private need(n: number) {
    if (this.pos + n > this.buf.length) throw new Error('truncated D-Bus message')
  }

  read(sig: string): any {
    if (++this.depth > MAX_DEPTH) throw new Error('D-Bus value nested too deeply')
    try {
      return this.readValue(sig)
    } finally {
      this.depth--
    }
  }

  private readValue(sig: string): any {
    const c = sig[0]
    const b = this.buf
    const le = this.le
    switch (c) {
      case 'y':
        this.need(1)
        return b[this.pos++]
      case 'b':
        return this.u32() !== 0
      case 'n':
      case 'q': {
        this.align(2)
        const n = c === 'n' ? (le ? b.readInt16LE(this.pos) : b.readInt16BE(this.pos)) : le ? b.readUInt16LE(this.pos) : b.readUInt16BE(this.pos)
        this.pos += 2
        return n
      }
      case 'i': {
        this.align(4)
        const n = le ? b.readInt32LE(this.pos) : b.readInt32BE(this.pos)
        this.pos += 4
        return n
      }
      case 'u':
      case 'h':
        return this.u32()
      case 'x':
      case 't': {
        this.align(8)
        const n = c === 'x' ? (le ? b.readBigInt64LE(this.pos) : b.readBigInt64BE(this.pos)) : le ? b.readBigUInt64LE(this.pos) : b.readBigUInt64BE(this.pos)
        this.pos += 8
        return n
      }
      case 'd': {
        this.align(8)
        const n = le ? b.readDoubleLE(this.pos) : b.readDoubleBE(this.pos)
        this.pos += 8
        return n
      }
      case 's':
      case 'o': {
        const n = this.u32()
        this.need(n + 1)
        const s = b.toString('utf8', this.pos, this.pos + n)
        this.pos += n + 1
        return s
      }
      case 'g': {
        this.need(1)
        const n = b[this.pos++]
        this.need(n + 1)
        const s = b.toString('utf8', this.pos, this.pos + n)
        this.pos += n + 1
        return s
      }
      case 'v': {
        const t = this.read('g')
        if (splitSignature(t).length !== 1) throw new Error(`bad D-Bus variant type: ${t}`)
        return new Variant(t, this.read(t))
      }
      case 'a': {
        const elem = sig.slice(1)
        const n = this.u32()
        if (n > MAX_ARRAY) throw new Error('D-Bus array too long')
        if (!(elem[0] in ALIGN)) throw new Error(`bad D-Bus array type: ${sig}`)
        this.align(ALIGN[elem[0]])
        const end = this.pos + n
        this.need(n)
        if (elem === 'y') {
          const out = Buffer.from(b.subarray(this.pos, end))
          this.pos = end
          return out
        }
        if (elem[0] === '{') {
          const out: Record<string, unknown> = {}
          while (this.pos < end) {
            const at = this.pos
            const [k, v] = this.read(elem)
            if (this.pos <= at) throw new Error('bad D-Bus array')
            out[String(k)] = v
          }
          return out
        }
        const out: unknown[] = []
        while (this.pos < end) {
          const at = this.pos
          out.push(this.read(elem))
          // An element that takes no bytes (an empty struct) would loop forever.
          if (this.pos <= at) throw new Error('bad D-Bus array')
        }
        return out
      }
      case '(':
      case '{': {
        this.align(8)
        return splitSignature(sig.slice(1, -1)).map((t) => this.read(t))
      }
    }
    throw new Error(`can't read D-Bus type ${sig}`)
  }

  readAll(signature: string): unknown[] {
    return splitSignature(signature).map((t) => this.read(t))
  }
}

export const MessageType = { call: 1, return: 2, error: 3, signal: 4 } as const
const NO_REPLY = 1
const FIELD = { path: 1, interface: 2, member: 3, errorName: 4, replySerial: 5, destination: 6, sender: 7, signature: 8 } as const
const FIELD_TYPE: Record<number, string> = { 1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g' }

export interface Message {
  type: number
  flags?: number
  serial: number
  path?: string
  interface?: string
  member?: string
  errorName?: string
  replySerial?: number
  destination?: string
  sender?: string
  signature?: string
  body?: unknown[]
}

export function encodeMessage(m: Message): Buffer {
  const body = new Writer()
  if (m.signature) body.writeAll(m.signature, m.body ?? [])
  const fields: [number, Variant][] = []
  for (const [name, code] of Object.entries(FIELD)) {
    const v = (m as any)[name]
    if (v !== undefined && v !== '') fields.push([code, new Variant(FIELD_TYPE[code], v)])
  }
  const head = new Writer()
  head.write('y', 'l'.charCodeAt(0))
  head.write('y', m.type)
  head.write('y', m.flags ?? 0)
  head.write('y', 1)
  head.write('u', body.len)
  head.write('u', m.serial)
  head.write('a(yv)', fields)
  head.align(8)
  return Buffer.concat([head.done(), body.done()])
}

/** The length of the first whole message in buf, or 0 if more bytes are needed. */
export function messageLength(buf: Buffer): number {
  if (buf.length < 16) return 0
  const le = buf[0] === 0x6c
  const body = le ? buf.readUInt32LE(4) : buf.readUInt32BE(4)
  const fields = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12)
  const total = 16 + fields + ((8 - (fields % 8)) % 8) + body
  if (total > MAX_MESSAGE) throw new Error('D-Bus message too large')
  return buf.length >= total ? total : 0
}

export function decodeMessage(buf: Buffer): Message {
  const le = buf[0] === 0x6c
  if (!le && buf[0] !== 0x42) throw new Error('bad D-Bus message')
  const r = new Reader(buf, 12, le)
  const fields = r.read('a(yv)') as [number, Variant][]
  const m: Message = { type: buf[1], flags: buf[2], serial: le ? buf.readUInt32LE(8) : buf.readUInt32BE(8) }
  for (const [code, v] of fields) {
    const name = Object.entries(FIELD).find(([, c]) => c === code)?.[0]
    if (name) (m as any)[name] = v.value
  }
  const fieldsLen = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12)
  const start = 16 + fieldsLen + ((8 - (fieldsLen % 8)) % 8)
  m.body = m.signature ? new Reader(buf, start, le, start).readAll(m.signature) : []
  return m
}

/** One exported interface: methods by name, properties read through getters, and signal signatures. */
export interface Interface {
  methods?: Record<string, { in?: string; out?: string; fn: (...args: any[]) => unknown }>
  properties?: Record<string, { sig: string; get: () => unknown }>
  signals?: Record<string, string>
}

/** The session bus's socket, from DBUS_SESSION_BUS_ADDRESS (unix:path= or unix:abstract=). */
export function sessionBusPath(env = processEnv()): string {
  const addr = env.DBUS_SESSION_BUS_ADDRESS
  if (!addr) return `/run/user/${process.getuid?.() ?? 0}/bus`
  for (const one of addr.split(';')) {
    if (!one.startsWith('unix:')) continue
    const kv = Object.fromEntries(one.slice(5).split(',').map((p) => p.split('=').map(decodeURIComponent)))
    if (kv.path) return kv.path
    if (kv.abstract) return `\0${kv.abstract}`
  }
  throw new Error(`no unix socket in DBUS_SESSION_BUS_ADDRESS (${addr})`)
}

export class Bus {
  /** This connection's unique name, like :1.42. */
  name = ''
  private sock: net.Socket
  private serial = 1
  private pending = new Map<number, { resolve: (body: unknown[]) => void; reject: (e: Error) => void }>()
  private objects = new Map<string, Map<string, Interface>>()
  private handlers: { match: Partial<Message>; fn: (m: Message) => void }[] = []
  private closed = false
  onClose?: () => void

  private constructor(sock: net.Socket) {
    this.sock = sock
  }

  static async connect(path = sessionBusPath()): Promise<Bus> {
    const sock = net.createConnection({ path })
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', resolve)
      sock.once('error', reject)
    })
    const uid = String(process.getuid?.() ?? 0)
    sock.write(`\0AUTH EXTERNAL ${Buffer.from(uid).toString('hex')}\r\n`)
    const line = await new Promise<string>((resolve, reject) => {
      let got = ''
      const onData = (d: Buffer) => {
        got += d.toString('latin1')
        const i = got.indexOf('\r\n')
        if (i < 0) return
        sock.off('data', onData)
        if (got.length > i + 2) sock.unshift(Buffer.from(got.slice(i + 2), 'latin1'))
        resolve(got.slice(0, i))
      }
      sock.on('data', onData)
      sock.once('error', reject)
    })
    if (!line.startsWith('OK ')) {
      sock.destroy()
      throw new Error(`D-Bus auth refused: ${line}`)
    }
    sock.write('BEGIN\r\n')
    const bus = new Bus(sock)
    bus.listen()
    const [name] = await bus.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'Hello' })
    bus.name = String(name)
    return bus
  }

  private listen() {
    let buf: Buffer = Buffer.alloc(0)
    this.sock.on('data', (d: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d
      for (;;) {
        let n: number
        try {
          n = messageLength(buf)
        } catch {
          // A peer claiming a message over the spec's limit: hang up rather than buffer it.
          this.sock.destroy()
          return
        }
        if (!n) break
        const one = buf.subarray(0, n)
        buf = buf.subarray(n)
        let m: Message
        try {
          m = decodeMessage(one)
        } catch {
          continue
        }
        this.dispatch(m)
      }
    })
    const end = () => {
      if (this.closed) return
      this.closed = true
      for (const p of this.pending.values()) p.reject(new Error('D-Bus connection closed'))
      this.pending.clear()
      this.onClose?.()
    }
    this.sock.on('close', end)
    this.sock.on('error', end)
  }

  private send(m: Omit<Message, 'serial'>): number {
    const serial = this.serial++
    if (!this.closed) this.sock.write(encodeMessage({ ...m, serial }))
    return serial
  }

  call(m: { destination: string; path: string; interface?: string; member: string; signature?: string; body?: unknown[] }, timeoutMs = 25_000): Promise<unknown[]> {
    if (this.closed) return Promise.reject(new Error('D-Bus connection closed'))
    return new Promise((resolve, reject) => {
      const serial = this.send({ type: MessageType.call, ...m })
      const timer = setTimeout(() => {
        this.pending.delete(serial)
        reject(new DBusError('org.freedesktop.DBus.Error.NoReply', `${m.member}: no reply`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(serial, {
        resolve: (b) => (clearTimeout(timer), resolve(b)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
    })
  }

  emit(path: string, iface: string, member: string, signature = '', body: unknown[] = []) {
    this.send({ type: MessageType.signal, flags: NO_REPLY, path, interface: iface, member, signature, body })
  }

  /** Receive signals matching `match` (also registered with the bus as a match rule). */
  async on(match: { sender?: string; interface?: string; member?: string; path?: string }, fn: (m: Message) => void) {
    this.handlers.push({ match, fn })
    const rule = ["type='signal'", ...Object.entries(match).map(([k, v]) => `${k}='${v}'`)].join(',')
    await this.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'AddMatch', signature: 's', body: [rule] })
  }

  export(path: string, name: string, iface: Interface) {
    if (!this.objects.has(path)) this.objects.set(path, new Map())
    this.objects.get(path)!.set(name, iface)
  }

  /** Asks the bus for a well-known name; true if this connection now owns it (no queueing). */
  async requestName(name: string): Promise<boolean> {
    const [r] = await this.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'RequestName', signature: 'su', body: [name, 4] })
    return r === 1 || r === 4
  }

  async nameHasOwner(name: string): Promise<boolean> {
    const [r] = await this.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'NameHasOwner', signature: 's', body: [name] })
    return r === true
  }

  close() {
    this.sock.end()
    this.sock.destroy()
  }

  private dispatch(m: Message) {
    if (m.type === MessageType.return || m.type === MessageType.error) {
      const p = m.replySerial === undefined ? undefined : this.pending.get(m.replySerial)
      if (!p) return
      this.pending.delete(m.replySerial!)
      if (m.type === MessageType.return) p.resolve(m.body ?? [])
      else p.reject(new DBusError(m.errorName ?? 'org.freedesktop.DBus.Error.Failed', String(m.body?.[0] ?? m.errorName)))
      return
    }
    if (m.type === MessageType.signal) {
      for (const h of this.handlers) {
        if (Object.entries(h.match).every(([k, v]) => k === 'sender' ? true : (m as any)[k] === v)) h.fn(m)
      }
      return
    }
    if (m.type === MessageType.call) void this.answer(m)
  }

  private async answer(m: Message) {
    const reply = (signature: string, body: unknown[]) => {
      if ((m.flags ?? 0) & NO_REPLY) return
      this.send({ type: MessageType.return, flags: NO_REPLY, replySerial: m.serial, destination: m.sender, signature, body })
    }
    const fail = (name: string, message: string) => {
      if ((m.flags ?? 0) & NO_REPLY) return
      this.send({ type: MessageType.error, flags: NO_REPLY, replySerial: m.serial, destination: m.sender, errorName: name, signature: 's', body: [message] })
    }
    const ifaces = this.objects.get(m.path ?? '')
    try {
      if (m.interface === 'org.freedesktop.DBus.Peer') {
        if (m.member === 'Ping') return reply('', [])
        if (m.member === 'GetMachineId') return reply('s', [''])
      }
      if (m.interface === 'org.freedesktop.DBus.Introspectable' && m.member === 'Introspect') return reply('s', [this.introspect(m.path ?? '/')])
      if (!ifaces) return fail('org.freedesktop.DBus.Error.UnknownObject', `no object at ${m.path}`)
      if (m.interface === 'org.freedesktop.DBus.Properties') {
        const [name, prop] = (m.body ?? []) as string[]
        const iface = ifaces.get(name)
        if (!iface) return fail('org.freedesktop.DBus.Error.UnknownInterface', `no interface ${name}`)
        if (m.member === 'GetAll') {
          const all: Record<string, Variant> = {}
          for (const [k, p] of Object.entries(iface.properties ?? {})) all[k] = new Variant(p.sig, p.get())
          return reply('a{sv}', [all])
        }
        if (m.member === 'Get') {
          const p = iface.properties && Object.hasOwn(iface.properties, prop) ? iface.properties[prop] : undefined
          if (!p) return fail('org.freedesktop.DBus.Error.UnknownProperty', `no property ${prop}`)
          return reply('v', [new Variant(p.sig, p.get())])
        }
        return fail('org.freedesktop.DBus.Error.PropertyReadOnly', 'read-only')
      }
      const candidates = m.interface ? [ifaces.get(m.interface)] : [...ifaces.values()]
      const member = m.member ?? ''
      const method = candidates.map((i) => (i?.methods && Object.hasOwn(i.methods, member) ? i.methods[member] : undefined)).find(Boolean)
      if (!method) return fail('org.freedesktop.DBus.Error.UnknownMethod', `no method ${m.interface}.${m.member}`)
      // Methods get only the arguments they declare.
      if ((m.signature ?? '') !== (method.in ?? '')) return fail('org.freedesktop.DBus.Error.InvalidArgs', `${member} takes (${method.in ?? ''})`)
      const out = await method.fn(...(m.body ?? []))
      const outSig = method.out ?? ''
      reply(outSig, outSig ? (splitSignature(outSig).length === 1 ? [out] : (out as unknown[])) : [])
    } catch (e: any) {
      fail(e instanceof DBusError ? e.type : 'org.freedesktop.DBus.Error.Failed', String(e?.message ?? e))
    }
  }

  private introspect(path: string): string {
    const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
    const ifaces = this.objects.get(path)
    const parts = ['<node>']
    for (const [name, i] of ifaces ?? []) {
      parts.push(`<interface name="${esc(name)}">`)
      for (const [m, d] of Object.entries(i.methods ?? {})) {
        parts.push(`<method name="${esc(m)}">`)
        for (const t of splitSignature(d.in ?? '')) parts.push(`<arg type="${esc(t)}" direction="in"/>`)
        for (const t of splitSignature(d.out ?? '')) parts.push(`<arg type="${esc(t)}" direction="out"/>`)
        parts.push('</method>')
      }
      for (const [p, d] of Object.entries(i.properties ?? {})) parts.push(`<property name="${esc(p)}" type="${esc(d.sig)}" access="read"/>`)
      for (const [s, sig] of Object.entries(i.signals ?? {})) {
        parts.push(`<signal name="${esc(s)}">`)
        for (const t of splitSignature(sig)) parts.push(`<arg type="${esc(t)}"/>`)
        parts.push('</signal>')
      }
      parts.push('</interface>')
    }
    const prefix = path === '/' ? '/' : `${path}/`
    const kids = new Set([...this.objects.keys()].filter((p) => p.startsWith(prefix) && p !== path).map((p) => p.slice(prefix.length).split('/')[0]))
    for (const k of kids) parts.push(`<node name="${esc(k)}"/>`)
    parts.push('</node>')
    return parts.join('')
  }
}
