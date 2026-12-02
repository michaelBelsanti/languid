// Held-out evaluation of a model "arm" on Blip's prompts, the same way for every arm: Blip's real system
// prompt and tools (from a trial's trajectory), the held-out message (with its history), up to four tool
// rounds where every tool answers that it isn't available here, then the final reply graded with the
// examiner's checks. Any OpenAI-compatible endpoint works: Modal's Inkling, OpenRouter, vLLM on Modal,
// Tinker's OpenAI-compatible sampler.
//
//   just secrets run -- node scripts/blip-ft/evalarm.ts <arm name> <base url> <model> <key env> \
//       <heldout.json> <trajectory.json> <out.json> [samples]
// heldout.json: [{ id, messages: [{role, content}] }] (history then the held-out message).

import fs from 'node:fs'
import { allPass, grade } from './dataset.ts'

interface Held { id: string; messages: { role: 'user' | 'assistant'; content: string }[] }

const STUB = 'This tool is not available in this evaluation. Answer from what you already know.'

export async function chat(base: string, key: string, model: string, messages: unknown[], tools: unknown[]) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(300_000),
      body: JSON.stringify({ model, messages, tools, max_tokens: 8000 }),
    }).catch((e: Error) => ({ ok: false, status: 599, text: async () => e.message, json: async () => ({}) }) as unknown as Response)
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((ok) => setTimeout(ok, 3000 * 2 ** attempt))
      continue
    }
    if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 300)}`)
    const body = (await res.json()) as { choices: { message: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } }
    return { message: body.choices[0].message, usage: body.usage ?? {} }
  }
}

async function main() {
  const [arm, base, model, keyEnv, heldFile, trajFile, out, samplesArg] = process.argv.slice(2)
  const key = process.env[keyEnv] ?? keyEnv
  const held: Held[] = JSON.parse(fs.readFileSync(heldFile, 'utf8'))
  const traj = JSON.parse(fs.readFileSync(trajFile, 'utf8')) as { agent: { tool_definitions?: unknown[] }; steps: { source: string; message?: string }[] }
  // FT_SYSTEM_APPEND adds rules to the system prompt: the cheap arm, prompting instead of training.
  const system = (traj.steps.find((s) => s.source === 'system')?.message ?? '') + (process.env.FT_SYSTEM_APPEND ? `\n\n${process.env.FT_SYSTEM_APPEND}` : '')
  const tools = traj.agent.tool_definitions ?? []
  const samples = Number(samplesArg ?? 2)
  const rows: { id: string; sample: number; reply: string; toolRounds: number; checks: Record<string, boolean | undefined>; passed: boolean; error?: string }[] = []
  let tokensIn = 0
  let tokensOut = 0
  const t0 = Date.now()
  for (const h of held) {
    for (let k = 0; k < samples; k++) {
      const messages: unknown[] = [{ role: 'system', content: system }, ...h.messages]
      let reply = ''
      let rounds = 0
      try {
        for (; rounds <= 4; rounds++) {
          const { message, usage } = await chat(base, key, model, messages, tools)
          tokensIn += usage.prompt_tokens ?? 0
          tokensOut += usage.completion_tokens ?? 0
          if (message.tool_calls?.length && rounds < 4) {
            messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls })
            for (const c of message.tool_calls) messages.push({ role: 'tool', tool_call_id: c.id, content: STUB })
            continue
          }
          reply = (message.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
          break
        }
        const prompt = h.messages.at(-1)?.content ?? ''
        const checks = reply ? await grade(prompt, reply) : { empty: false }
        rows.push({ id: h.id, sample: k, reply, toolRounds: rounds, checks, passed: !!reply && allPass(checks) })
      } catch (e) {
        rows.push({ id: h.id, sample: k, reply, toolRounds: rounds, checks: {}, passed: false, error: e instanceof Error ? e.message : String(e) })
      }
    }
    process.stderr.write('.')
  }
  const by = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length
  const checkIds = ['limit_questions', 'limit_em_dashes', 'one_thought_per_chunk']
  const summary = {
    arm,
    model,
    prompts: held.length,
    samples: rows.length,
    errors: by((r) => !!r.error),
    empty: by((r) => !r.error && !r.reply),
    passAll: by((r) => r.passed) / rows.length,
    passAllPrompts: held.filter((h) => rows.filter((r) => r.id === h.id).every((r) => r.passed)).length / held.length,
    byCheck: Object.fromEntries(checkIds.map((c) => [c, by((r) => r.checks[c] === true) / rows.length])),
    meanReplyChars: Math.round(rows.reduce((n, r) => n + r.reply.length, 0) / Math.max(1, rows.length)),
    usedTools: by((r) => r.toolRounds > 0) / rows.length,
    tokensIn,
    tokensOut,
    seconds: Math.round((Date.now() - t0) / 1000),
  }
  fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2))
  console.log(JSON.stringify(summary, null, 2))
}

if (import.meta.main) await main()
