// languid/pollLoop, the lint-ratchet rule (scripts/lint-ratchet.ts): a test that polls in a hand-rolled loop, a
// `for`/`while` that sleeps between tries or runs until a Date.now() deadline. Its count of tries is a guess at
// how fast the machine is, and CI's runner kept running out. test/wait.ts waitFor polls by a scaled deadline.
import { codeOnly } from './silent-catch.ts'

/** Where each polling loop starts. */
export function pollLoops(text: string): number[] {
  const { code } = codeOnly(text)
  const out: number[] = []
  for (const m of code.matchAll(/\b(for|while)\s*\(/g)) {
    // The loop's head: up to its matching ')'.
    let i = m.index + m[0].length
    let depth = 1
    const headStart = i
    while (i < code.length && depth) {
      if (code[i] === '(') depth++
      else if (code[i] === ')') depth--
      i++
    }
    const head = code.slice(headStart, i - 1)
    // for…of and for…in walk a list; a polling loop inside one is found on its own.
    if (/^\s*(const|let|var)\s+[\w{}\[\],\s]+\s+(of|in)\s/.test(head)) continue
    // Its body: a block, or one statement up to the end of the line.
    while (i < code.length && /\s/.test(code[i])) i++
    let body: string
    if (code[i] === '{') {
      const start = i
      depth = 0
      for (; i < code.length; i++) {
        if (code[i] === '{') depth++
        else if (code[i] === '}' && --depth === 0) break
      }
      body = code.slice(start, i + 1)
    } else body = code.slice(i, code.indexOf('\n', i) < 0 ? code.length : code.indexOf('\n', i))
    const deadline = /Date\.now\(\)/.test(head)
    // A raw sleep: a Promise around setTimeout, or node:timers/promises' delay. A pause that isn't polling (pacing a
    // loop over a list, a random kill delay) uses sleep() from test/wait.ts, which this doesn't count.
    const sleeps = /new Promise\s*(<[^>]*>)?\s*\(\s*\(?\s*\w*\s*\)?\s*=>\s*setTimeout\(|\bawait\s+(delay|setTimeout)\(/.test(body)
    if (deadline || sleeps) out.push(m.index)
  }
  return out
}
