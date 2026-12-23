import type { Item, Mark } from './store'

// Only a single explicit HTTP(S) URL is a paste-over-selection shortcut.
export function webAddress(value: string) {
  const url = value.trim()
  if (!/^https?:\/\/[^\s/\\?#]/i.test(url) || /[\s<>"\\\u0000-\u001f\u007f]/u.test(url)) return
  try {
    const parsed = new URL(url)
    if (parsed.hostname && parsed.href.length <= 4096) return parsed.href
  } catch {
    // Leave normal paste alone when the clipboard is not a URL.
  }
}

export function webLinkAttrs(id: string, mark: Mark) {
  const href = mark.href && webAddress(mark.href)
  if (!href) return
  return {
    href,
    target: '_blank',
    rel: 'noopener noreferrer',
    'data-link-id': id,
    'data-link-from': String(mark.from),
  }
}

// Offsets use UTF-16, like the editor and Y.Text. Keep surrounding formatting
// when the label changes length and never split a surrogate pair.
export function replaceWebLink(node: Item, from: number, to: number, label: string, href?: string) {
  const delta = label.length - (to - from)
  const content = node.content.slice(0, from) + label + node.content.slice(to)
  function offset(pos: number) {
    if (pos <= from) return pos
    if (pos >= to) return pos + delta
    const next = Math.min(pos, from + label.length)
    const unit = content.charCodeAt(next)
    return unit >= 0xdc00 && unit <= 0xdfff ? next - 1 : next
  }
  const marks: Mark[] = []
  for (const m of node.meta.marks) {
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
    ...(content === node.content ? {} : { content }),
    meta: { ...node.meta, marks },
  }
}
