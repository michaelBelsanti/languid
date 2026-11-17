export default function slugify(text, { maxLength } = {}) {
  let s = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (maxLength !== undefined && s.length > maxLength) {
    const cut = s.slice(0, maxLength + 1).lastIndexOf('-')
    s = cut > 0 ? s.slice(0, cut) : s.slice(0, maxLength)
  }
  return s
}
