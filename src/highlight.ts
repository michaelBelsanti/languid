/**
 * Syntax highlighting for the docs' code blocks, done on the server: no script, no library. Each language is a list of
 * sticky patterns tried in order at each position; a match becomes a <span class="tk-…">, anything else passes through
 * escaped. The docs colour them (web.ts, .tk-*): the command in ink, flags and keywords lilac, strings clay.
 *
 * tk-c comment · tk-s string · tk-k keyword · tk-n number or literal · tk-p property or key · tk-v variable · tk-f flag · tk-x a shell command's name
 */

type Rule = [RegExp, string]

const words = (list: string) => new RegExp(`\\b(?:${list.trim().split(/\s+/).join('|')})\\b`, 'y')

const JS: Rule[] = [
  [/\/\/[^\n]*/y, 'c'],
  [/\/\*[^]*?\*\//y, 'c'],
  [/`(?:\\[^]|[^`\\])*`/y, 's'],
  [/'(?:\\.|[^'\\\n])*'/y, 's'],
  [/"(?:\\.|[^"\\\n])*"/y, 's'],
  [words('async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new of return static switch throw try typeof var void while yield'), 'k'],
  [words('true false null undefined NaN Infinity this'), 'n'],
  [/\b\d[\d_]*(?:\.\d+)?\b/y, 'n'],
  [/\b[A-Za-z_$][\w$]*(?=\s*:(?!:))/y, 'p'],
]

const PY: Rule[] = [
  [/#[^\n]*/y, 'c'],
  [/[rbfu]{0,2}"""[^]*?"""/iy, 's'],
  [/[rbfu]{0,2}'''[^]*?'''/iy, 's'],
  [/[rbfu]{0,2}"(?:\\.|[^"\\\n])*"/iy, 's'],
  [/[rbfu]{0,2}'(?:\\.|[^'\\\n])*'/iy, 's'],
  [words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'), 'k'],
  [words('True False None self'), 'n'],
  [/\b\d[\d_]*(?:\.\d+)?\b/y, 'n'],
]

const JSON_RULES: Rule[] = [
  [/"(?:\\.|[^"\\\n])*"(?=\s*:)/y, 'p'],
  [/"(?:\\.|[^"\\\n])*"/y, 's'],
  [words('true false null'), 'n'],
  [/-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y, 'n'],
]

const SH: Rule[] = [
  [/(?<=^|\s)#[^\n]*/my, 'c'],
  [/'[^']*'/y, 's'],
  [/"(?:\\.|[^"\\])*"/y, 's'],
  [/\$\{[^}\n]*\}|\$\(?[A-Za-z_][\w]*\)?|\$[A-Za-z_][\w]*(?::[\w]+)?/y, 'v'],
  [/(?<=^|\s)--?[A-Za-z][\w-]*/my, 'f'],
  [/(?<=^|\|\s*|&&\s*|;\s*)(?:export|cd|if|then|fi|for|do|done|in|while|case|esac|function)\b/my, 'k'],
  // The command a line (or a pipe) starts with: `languid`, `curl`, `irm`.
  [/(?<=^|\|\s*|&&\s*|;\s*)[A-Za-z_][\w.-]*(?=\s|$)/my, 'x'],
]

const HTTP: Rule[] = [
  [/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/my, 'k'],
  [/^[A-Za-z][\w-]*(?=:\s)/my, 'p'],
  ...JSON_RULES,
]

const LANGS: Record<string, Rule[]> = {
  js: JS, javascript: JS, mjs: JS, ts: JS, typescript: JS, jsx: JS, tsx: JS,
  py: PY, python: PY,
  json: JSON_RULES, jsonc: JSON_RULES,
  sh: SH, bash: SH, shell: SH, zsh: SH, console: SH, powershell: SH, ps1: SH,
  http: HTTP,
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** `text` as escaped HTML, with highlight spans when `lang` is one this knows. */
export function highlight(text: string, lang: string | undefined): string {
  const rules = LANGS[(lang ?? '').toLowerCase()]
  if (!rules) return escape(text)
  let out = ''
  let plain = ''
  let i = 0
  outer: while (i < text.length) {
    // Patterns only start a token at a word boundary, so `$` in `a$b` or a digit in `x1` stays plain.
    const prev = text[i - 1] ?? ''
    if (!/[\w$]/.test(prev) || !/[\w$]/.test(text[i])) {
      for (const [re, cls] of rules) {
        // A word after a dot is a property (`res.catch`), never a keyword.
        if (prev === '.' && (cls === 'k' || cls === 'n')) continue
        re.lastIndex = i
        const m = re.exec(text)
        if (m && m[0].length) {
          out += escape(plain) + `<span class="tk-${cls}">${escape(m[0])}</span>`
          plain = ''
          i += m[0].length
          continue outer
        }
      }
    }
    plain += text[i++]
  }
  return out + escape(plain)
}
