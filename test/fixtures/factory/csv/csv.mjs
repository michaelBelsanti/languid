export function parse(text) {
  const rows = []
  let row = [], field = '', i = 0, quoted = false, line = 1, rowLine = 1
  const endField = () => (row.push(field), (field = ''))
  const endRow = () => (endField(), rows.push({ row, line: rowLine }), (row = []))
  while (i < text.length) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), (i += 2)
      else if (c === '"') (quoted = false), i++
      else (c === '\n' && line++, (field += c), i++)
    } else if (c === '"') (quoted = true), i++
    else if (c === ',') endField(), i++
    else if (c === '\r' && text[i + 1] === '\n') endRow(), (i += 2), (rowLine = ++line)
    else if (c === '\n') endRow(), i++, (rowLine = ++line)
    else (field += c), i++
  }
  if (quoted) throw new Error('unterminated quote')
  if (field !== '' || row.length) endRow()
  if (!rows.length) return []
  const [head, ...body] = rows
  return body.map(({ row: r, line: l }) => {
    if (r.length > head.row.length) throw new Error(`line ${l}: ${r.length} fields, header has ${head.row.length}`)
    return Object.fromEntries(head.row.map((h, k) => [h, r[k] ?? '']))
  })
}
