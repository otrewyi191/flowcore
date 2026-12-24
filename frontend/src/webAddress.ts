import type { Item, Mark } from './store'

// Only a single explicit HTTP(S) URL is a paste-over-selection shortcut.
export function webAddress(value: string) {
  const url = value.trim()
  if (!/^https?:\/\/[^\s/\\?#]/i.test(url) || /[\s<>"\\\u0000-\u001f\u007f]/u.test(url)) return
  try {
    const parsed = new URL(url)
    if (!parsed.hostname || parsed.href.length > 4096) return
    // Preserve bare origins and decimal hosts as entered in the link editor.
    if (parsed.href === url + '/') return url
    return /^https?:\/\/\d+(?::\d+)?(?:[/?#]|$)/.test(url) &&
      /^[\x21-\x7e]+$/.test(url) &&
      url.length <= 4096
      ? url
      : parsed.href
  } catch {
    // Leave normal paste alone when the clipboard is not a URL.
  }
}

// Ignore sentence punctuation and unmatched closing
// brackets while preserving balanced parentheses in paths such as /wiki/A_(B).
export const urlPattern = /https?:\/\/[^\s<>"'，。；！？、（）【】「」“”‘’《》]+/giu
export function pastedLinks(text: string, offset = 0): Mark[] {
  const links: Mark[] = []
  for (const match of text.matchAll(urlPattern)) {
    const raw = match[0]
    if (raw.length > 4096) continue
    let value = raw.replace(/[,.;!?]+$/u, '')
    for (const [left, right] of [
      ['(', ')'],
      ['[', ']'],
      ['{', '}'],
    ]) {
      let excess = value.split(right).length - value.split(left).length
      while (excess-- > 0 && value.endsWith(right)) value = value.slice(0, -1).replace(/[,.;!?]+$/u, '')
    }
    const href = webAddress(value)
    if (!href) continue
    const from = offset + match.index
    links.push({ style: 'link', from, to: from + value.length, href })
    if (links.length === 1024) break
  }
  return links
}

// Only a newly inserted delimiter counts. Loading text, moving the caret or
// editing somewhere before a pre-existing space must not create a link.
export function insertedSpace(before: string, after: string, caret: number) {
  const end = caret - 1
  if (end < 0 || ![' ', '\u00a0', '\u3000', '\n'].includes(after[end])) return
  if (after.length === before.length + 1 && before === after.slice(0, end) + after.slice(caret))
    return end
}

// Inspect only the token immediately before an inserted space or line break.
// A delimiter must never retarget an existing label, even a partially edited one.
export function typedLink(text: string, end: number, marks: Mark[] = []) {
  const prefix = text.slice(Math.max(0, end - 4096), end)
  const start = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('\n'), prefix.lastIndexOf('\t')) + 1
  const token = prefix.slice(start)
  if (!/https?:\/\//i.test(token)) return
  const link = pastedLinks(token, end - token.length).at(-1)
  if (!link || link.to !== end || overlapsLink(marks, link)) return
  return link
}

export function overlapsLink(marks: Mark[], link: Mark) {
  return marks.some((m) => m.style === 'link' && m.from < link.to && m.to > link.from)
}

// All offsets are relative to the original clipboard string, including when
// extracting a single indented line for an outline import.
export function marksWithin(marks: Mark[], start: number, length: number) {
  const end = start + length
  return marks.flatMap((mark) => {
    if (mark.style === 'link' && (mark.from < start || mark.to > end)) return []
    const from = Math.max(start, mark.from)
    const to = Math.min(end, mark.to)
    return from < to ? [{ ...mark, from: from - start, to: to - start }] : []
  })
}

// Mirror the server's UTF-16 range remapping for unsaved drafts. Insertion
// at either edge stays outside the link, deletion shortens the visible label.
export function shiftLinks(links: Mark[], from: number, to: number, length: number) {
  const delta = length - (to - from)
  return links
    .map((m) => {
      if (m.to <= from) return m
      if (m.from >= to) return { ...m, from: m.from + delta, to: m.to + delta }
      return {
        ...m,
        from: m.from > from ? from + length : m.from,
        to: m.to >= to ? m.to + delta : from,
      }
    })
    .filter((m) => m.to > m.from)
}

export function applyPastedLinks(marks: Mark[], added: Mark[]) {
  const result: Mark[] = []
  for (const mark of marks) {
    if (mark.style !== 'link') {
      result.push(mark)
      continue
    }
    let start = mark.from
    for (const link of added) {
      if (link.to <= start || link.from >= mark.to) continue
      if (start < link.from) result.push({ ...mark, from: start, to: link.from })
      start = link.to
    }
    if (start < mark.to) result.push({ ...mark, from: start })
  }
  return [...result, ...added].slice(0, 1024)
}

export function webLinkAttrs(id: string, mark: Mark) {
  const href = mark.href && webAddress(mark.href)
  if (!href) return
  return {
    href,
    title: href,
    target: '_blank',
    rel: 'noopener noreferrer',
    'data-link-id': id,
    'data-link-from': String(mark.from),
  }
}

// Offsets use UTF-16, like the editor and Y.Text. Keep surrounding formatting
// when the label changes length and never split a surrogate pair.
export function replaceWebLink(
  node: Item,
  from: number,
  to: number,
  label: string,
  href?: string,
  field: 'content' | 'note' = 'content',
) {
  const key = field === 'content' ? 'marks' : 'note_links'
  const delta = label.length - (to - from)
  const content = node[field].slice(0, from) + label + node[field].slice(to)
  function offset(pos: number) {
    if (pos <= from) return pos
    if (pos >= to) return pos + delta
    const next = Math.min(pos, from + label.length)
    const unit = content.charCodeAt(next)
    return unit >= 0xdc00 && unit <= 0xdfff ? next - 1 : next
  }
  const marks: Mark[] = []
  for (const m of node.meta[key] ?? []) {
    if (m.style === 'link' && m.from < to && m.to > from) {
      if (m.from < from) marks.push({ ...m, to: from })
      if (m.to > to) marks.push({ ...m, from: to + delta, to: m.to + delta })
    } else {
      const start = offset(m.from),
        end = offset(m.to)
      if (end > start) marks.push({ ...m, from: start, to: end })
    }
  }
  if (href) marks.push({ style: 'link', from, to: from + label.length, href })
  return {
    ...(content === node[field] ? {} : { [field]: content }),
    meta: { ...node.meta, [key]: marks },
  }
}
