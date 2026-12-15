// languid/silentCatch, the lint-ratchet rule (scripts/lint-ratchet.ts): a failure swallowed without a word in
// shipped TypeScript. It finds
//
//   catch {}  catch (e) {}  catch { // a comment }      an empty or comment-only catch block
//   .catch(() => {})  .catch(() => { /* a comment */ })  an empty or comment-only catch callback
//   .catch(() => undefined)  .catch(() => null)  .catch(noop)   one that returns nothing
//
// The fix is src/dropped.ts: `catch (e) { dropped('why it is fine', e) }` or `.catch((e) => dropped('why', e))`,
// which counts the reason and tells the service's ops log, or `.catch(alreadyReported)` for a promise chain whose
// caller already sees the failure. Code inside strings and template literals (pages' browser scripts) and in
// comments isn't TypeScript run here, so it's left out.

export interface SilentCatch {
  index: number
  length: number
  /** try: a catch block; arrow: a .catch callback; nullish: a .catch returning undefined or null. */
  kind: 'try' | 'arrow' | 'nullish'
  /** The comment that stood in for handling it, if any. */
  comment: string
}

/** The text with strings, template literal text and comments blanked to spaces (newlines kept), and a mask of comments. */
export function codeOnly(text: string): { code: string; inComment: Uint8Array } {
  const out = text.split('')
  const inComment = new Uint8Array(text.length)
  const blank = (from: number, to: number, comment = false) => {
    for (let k = from; k < to && k < text.length; k++) {
      if (out[k] !== '\n') out[k] = ' '
      if (comment) inComment[k] = 1
    }
  }
  // A stack of template literals whose ${…} we're inside: the brace depth at which each one resumes.
  const templates: number[] = []
  let depth = 0
  let i = 0
  const template = () => {
    // At a backtick or a closing } of ${…}: blank text up to the closing backtick or the next ${.
    const start = i
    i++
    while (i < text.length) {
      const c = text[i]
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === '`') {
        blank(start + 1, i)
        i++
        return
      }
      if (c === '$' && text[i + 1] === '{') {
        blank(start + 1, i)
        templates.push(depth)
        depth++
        i += 2
        return
      }
      i++
    }
    blank(start + 1, i)
  }
  /** The last code token before `at` on this stretch: a punctuator, or a word such as return. */
  const prevCode = (at: number) => {
    let k = at - 1
    while (k >= 0 && (out[k] === ' ' || out[k] === '\t' || out[k] === '\n' || out[k] === '\r')) k--
    if (k < 0) return ''
    if (/\w/.test(out[k])) {
      let w = k
      while (w > 0 && /\w/.test(out[w - 1])) w--
      return out.slice(w, k + 1).join('')
    }
    return out[k]
  }
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') {
      const end = text.indexOf('\n', i)
      blank(i, end < 0 ? text.length : end, true)
      i = end < 0 ? text.length : end
    } else if (c === '/' && n === '*') {
      const end = text.indexOf('*/', i + 2)
      blank(i, end < 0 ? text.length : end + 2, true)
      i = end < 0 ? text.length : end + 2
    } else if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$|\breturn$|\btypeof$/.test(prevCode(i))) {
      // A regex literal: skip to its closing slash (outside a character class), so quotes in it aren't strings.
      i++
      let cls = false
      while (i < text.length && text[i] !== '\n') {
        const r = text[i]
        if (r === '\\') i++
        else if (r === '[') cls = true
        else if (r === ']') cls = false
        else if (r === '/' && !cls) break
        i++
      }
      i++
    } else if (c === "'" || c === '"') {
      const start = i
      i++
      while (i < text.length && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1
      blank(start + 1, i)
      i++
    } else if (c === '`') {
      template()
    } else if (c === '{') {
      depth++
      i++
    } else if (c === '}') {
      depth--
      if (templates.length && templates[templates.length - 1] === depth) {
        templates.pop()
        template()
      } else i++
    } else i++
  }
  return { code: out.join(''), inComment }
}

const WS_OR_COMMENTS = String.raw`(?:\s|//[^\n]*\n|/\*[\s\S]*?\*/)*`
const PARAMS = String.raw`(?:\(\s*_?\w*\s*(?::\s*\w+\s*)?\)|_?\w+)`
const PATTERNS: [SilentCatch['kind'], RegExp][] = [
  ['try', new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*\{(${WS_OR_COMMENTS})\}`, 'g')],
  ['arrow', new RegExp(String.raw`\.catch\(\s*${PARAMS}\s*=>\s*\{(${WS_OR_COMMENTS})\}\s*\)`, 'g')],
  ['nullish', new RegExp(String.raw`\.catch\(\s*${PARAMS}\s*=>\s*(?:undefined|null|void 0)\s*\)`, 'g')],
  ['nullish', /\.catch\(\s*noop\s*\)/g],
]

/** Every silent catch in a file of TypeScript. */
export function silentCatches(text: string): SilentCatch[] {
  const { code, inComment } = codeOnly(text)
  const out: SilentCatch[] = []
  for (const [kind, re] of PATTERNS) {
    // Comments were blanked in `code`, so a comment-only body matches as whitespace; read the comment from `text`.
    for (const m of code.matchAll(re)) {
      if (inComment[m.index]) continue
      const original = text.slice(m.index, m.index + m[0].length)
      const comment = original
        .replace(/^[^{]*\{/, '')
        .replace(/\}\s*\)?$/, '')
        .replace(/\/\*+|\*+\/|^\s*\*|\/\//gm, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      out.push({ index: m.index, length: m[0].length, kind, comment: kind === 'nullish' ? '' : comment })
    }
  }
  return out.sort((a, b) => a.index - b.index)
}
