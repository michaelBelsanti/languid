// What `languid train log` reads from a trainer's files, turned into ai.languid.train.log points
// (src/training.ts). Two line formats, mixed freely, one step per line:
//
//   step 12 loss 1.234                     text: "step N" then name/value pairs
//   epoch 1 step 12/447 loss 3.21 (40s)    Tinker's: the step before the slash; times left out
//   {"step": 12, "reward": 0.61, "components": {"stopped": 1, "grounded": 0.5}}
//
// In JSON, numbers become series by their key (mean_reward and the like become `reward`), and the parts of
// a reward (an object named components, reward_components, rewards or parts) become `reward/<part>`. Other
// objects of numbers become `<key>/<name>`. Times and counters that aren't metrics are left out.

export type Point = { step: number; values: Record<string, number> }

const STEP_KEYS = ['step', 'iteration', 'iter', 'global_step']
const SKIP = new Set([...STEP_KEYS, 'epoch', 'time', 'timestamp', 'elapsed', 'wall_time', 'epoch_time', 'ts'])
const REWARD_ALIASES = new Set(['reward', 'mean_reward', 'reward_mean', 'avg_reward', 'rewards_mean'])
const PART_KEYS = new Set(['components', 'reward_components', 'rewards', 'parts', 'reward_parts'])
const NAME = /^[A-Za-z0-9][\w.:/ -]{0,63}$/

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined)

function fromJson(o: Record<string, unknown>): Point | undefined {
  const step = STEP_KEYS.map((k) => num(o[k])).find((v) => v !== undefined)
  if (step === undefined || !Number.isInteger(step) || step < 0) return undefined
  const values: Record<string, number> = {}
  const put = (name: string, v: unknown) => {
    const n = num(v)
    if (n !== undefined && NAME.test(name)) values[name] = n
  }
  for (const [k, v] of Object.entries(o)) {
    if (SKIP.has(k)) continue
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const prefix = PART_KEYS.has(k) ? 'reward' : k
      for (const [part, x] of Object.entries(v as Record<string, unknown>)) put(`${prefix}/${part}`, x)
    } else put(REWARD_ALIASES.has(k) ? 'reward' : k, v)
  }
  return Object.keys(values).length ? { step, values } : undefined
}

function fromText(line: string): Point | undefined {
  const words = line.replace(/[,:=|]/g, ' ').split(/\s+/).filter(Boolean)
  const at = words.findIndex((w) => STEP_KEYS.includes(w.toLowerCase()))
  // "12/447": the step, of how many.
  const step = at >= 0 ? num(/^(\d+)(?:\/\d+)?$/.exec(words[at + 1] ?? '')?.[1]) : undefined
  if (step === undefined || !Number.isInteger(step) || step < 0) return undefined
  const values: Record<string, number> = {}
  for (let i = 0; i < words.length - 1; i++) {
    if (i === at) continue
    const n = num(words[i + 1])
    const name = words[i].toLowerCase()
    if (n !== undefined && num(words[i]) === undefined && !SKIP.has(name) && NAME.test(name)) values[REWARD_ALIASES.has(name) ? 'reward' : name] = n
  }
  return Object.keys(values).length ? { step, values } : undefined
}

/** Every step point in a trainer's log; lines that hold none (headers, warnings) are skipped. Throws when a non-empty log holds no points at all. */
export function parseMetrics(text: string): Point[] {
  const out: Point[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    let p: Point | undefined
    if (line.startsWith('{')) {
      try {
        p = fromJson(JSON.parse(line))
      } catch {
        p = undefined
      }
    } else p = fromText(line)
    if (p) out.push(p)
  }
  if (!out.length && text.trim()) {
    const sample = text.trim().split('\n')[0].slice(0, 120)
    throw new Error(`no steps in that log: each line needs "step N" and a value, like "step 12 loss 1.23", "epoch 1 step 12/447 loss 3.21" or {"step": 12, "loss": 1.23}. Its first line: ${sample}`)
  }
  return out
}

/** The batch size a trainer's log states ("batch_size": 16, batch_size=16, "batch size 16"), if it does. */
export function parseBatchSize(text: string): number | undefined {
  const m = /\bbatch[_ -]?size["'\s]*[:=]?\s*(\d{1,5})\b/i.exec(text)
  const n = m ? Number(m[1]) : Number.NaN
  return Number.isInteger(n) && n >= 1 ? n : undefined
}

/** `--checkpoint [name=]tinker://…[@step]`: the step from @N, else from a trailing stepN in the path. */
export function parseCheckpointFlag(flag: string): { step: number; sampler: string; name?: string } {
  const eq = flag.indexOf('=')
  const name = eq > 0 && !flag.slice(0, eq).includes('://') ? flag.slice(0, eq) : undefined
  let rest = name ? flag.slice(eq + 1) : flag
  let step: number | undefined
  const at = rest.lastIndexOf('@')
  if (at > 0 && /^\d+$/.test(rest.slice(at + 1))) {
    step = Number(rest.slice(at + 1))
    rest = rest.slice(0, at)
  }
  if (!/^tinker:\/\/\S{1,300}$/.test(rest)) throw new Error(`--checkpoint needs a tinker:// path: ${flag}`)
  step ??= Number(/step-?(\d+)$/.exec(rest)?.[1] ?? Number.NaN)
  if (!Number.isInteger(step)) throw new Error(`--checkpoint needs its step: name=tinker://…@step (${flag})`)
  return { step, sampler: rest, name: name ?? rest.split('/').pop() }
}
