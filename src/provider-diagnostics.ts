// Opt-in evidence at the HTTP boundary, before pi parses OpenAI-compatible SSE.
// Never emit headers, URLs, text, argument values/keys, tool names, or provider errors.
// Indexes refer to the request's offered tools. No output is repaired or suppressed.
import { dropped } from './dropped.ts'

const LIMIT = 65_536
const MARKER = '<|end_message|>'

type Tool = { name: string; parameters?: { required?: string[]; properties?: Record<string, unknown>; additionalProperties?: boolean }; strict?: boolean }
export type ProviderDiagnostic = {
  kind: 'provider-sse'; route: 'together' | 'custom'; status: number
  offered: number; strict: number; chunks: number; markers: number; truncated: boolean
  calls: { tool: number; invalidJson: boolean; missing: number; extra: number }[]
}

/** Wrap only the explicitly selected provider call, retaining its caller's fetch implementation. */
export function diagnosticFetch(base: typeof fetch, report: (summary: ProviderDiagnostic) => void): typeof fetch {
  return async (input, init) => {
    // pi's OpenAI adapter sends a string body. Never inspect or retain messages.
    let tools: Tool[] = []
    try {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      tools = (body?.tools ?? []).slice(0, 256).map((t: any) => t.function).filter((t: any) => typeof t?.name === 'string')
    } catch (e) {
      dropped('Diagnostics must not affect the request', e)
    }
    const response = await base(input, init)
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return response
    let route: ProviderDiagnostic['route'] = 'custom'
    try { if (['api.together.xyz', 'api.together.ai'].includes(new URL(input instanceof Request ? input.url : String(input)).hostname)) route = 'together' } catch (e) { dropped("a provider URL that won't parse: route stays custom", e) }
    const summary: ProviderDiagnostic = { kind: 'provider-sse', route, status: response.status, offered: tools.length, strict: tools.filter((t) => t.strict === true).length, chunks: 0, markers: 0, truncated: false, calls: [] }
    const calls = new Map<string, { name: string; args: string; overflow: boolean }>()
    const tails = new Map<number, string>()
    let pending = ''
    let discarding = false
    const decoder = new TextDecoder()
    const line = (value: string) => {
      if (!value.startsWith('data:')) return
      let event: any
      try { event = JSON.parse(value.slice(5).trim()) } catch { return }
      summary.chunks++
      for (const choice of event.choices ?? []) {
        const index = Number.isInteger(choice.index) ? choice.index : 0
        if (typeof choice.delta?.content === 'string') {
          const content = (tails.get(index) ?? '') + choice.delta.content
          summary.markers += content.split(MARKER).length - 1
          if (tails.size < 64 || tails.has(index)) tails.set(index, content.slice(-(MARKER.length - 1)))
          else summary.truncated = true
        }
        for (const t of choice.delta?.tool_calls ?? []) {
          const key = `${index}:${t.index}`
          let call = calls.get(key)
          if (!call) {
            if (calls.size >= 64) { summary.truncated = true; continue }
            call = { name: '', args: '', overflow: false }
            calls.set(key, call)
          }
          if (typeof t.function?.name === 'string') call.name = (call.name + t.function.name).slice(0, 1024)
          if (typeof t.function?.arguments === 'string') {
            if (call.args.length + t.function.arguments.length <= LIMIT && !call.overflow) call.args += t.function.arguments
            else { call.overflow = true; summary.truncated = true }
          }
        }
      }
    }
    const inspect = (chunk: Uint8Array) => {
      for (const part of decoder.decode(chunk, { stream: true }).split(/(?<=\n)/)) {
        const ends = part.endsWith('\n')
        if (!discarding) {
          if (pending.length + part.length > LIMIT) { pending = ''; discarding = true; summary.truncated = true }
          else pending += part
        }
        if (ends) {
          if (!discarding) line(pending.trimEnd())
          pending = ''; discarding = false
        }
      }
    }
    const finish = () => {
      if (pending && !discarding) line(pending)
      for (const call of calls.values()) {
        const tool = tools.findIndex((t) => t.name === call.name)
        const schema = tools[tool]?.parameters
        let args: any
        try { if (!call.overflow) args = JSON.parse(call.args) } catch (e) { dropped("a streamed tool call's arguments that aren't JSON yet", e) }
        const valid = args !== null && typeof args === 'object' && !Array.isArray(args)
        summary.calls.push({ tool, invalidJson: !valid, missing: valid ? (schema?.required ?? []).filter((k) => !(k in args)).length : 0, extra: valid && schema?.additionalProperties === false ? Object.keys(args).filter((k) => !Object.hasOwn(schema.properties ?? {}, k)).length : 0 })
      }
      try { report(summary) } catch (e) { dropped('Observability cannot break generation', e) }
    }
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // A malformed provider event must not change the byte stream.
        try { inspect(chunk) } catch { summary.truncated = true }
        controller.enqueue(chunk)
      },
      flush() { try { finish() } catch (e) { dropped('finishing a provider stream diagnostic', e) } },
    }))
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
}
