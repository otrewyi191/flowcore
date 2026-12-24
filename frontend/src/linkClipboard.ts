import type { Mark } from './store'
import { difference } from './realtime'
import { pastedLinks, shiftLinks, webAddress } from './webAddress'

// Internal note widgets don't occupy editor positions.
export function textOffset(root: HTMLElement, to: Node, index: number) {
  const range = document.createRange()
  range.selectNodeContents(root)
  range.setEnd(to, index)
  const fragment = range.cloneContents()
  fragment.querySelectorAll('.node-link').forEach((el) => el.remove())
  return fragment.textContent?.length ?? 0
}

type Span = { from: number; to: number; href: string; label: string }

// The destination can contain balanced parentheses. Also accept escaped
// punctuation from chat clients, e.g. [123]\(http\://123.com).
function markdownLinks(text: string) {
  const spans: Span[] = []
  const start = /(?<!!)\[((?:\\[^\r\n]|[^\[\]\\\r\n])+)\]\\?\((?=https?\\?:\/\/)/gi
  let match
  while ((match = start.exec(text)) && spans.length < 1024) {
    let depth = 0
    const at = start.lastIndex
    for (let i = at; i < text.length && i - at <= 8192; i++) {
      const c = text[i]
      if (/\s/.test(c)) break
      const escapedClose =
        c === '\\' && text[i + 1] === ')' && !depth && match[0].endsWith('\\(') && text[i + 2] !== ')'
      if (c === '\\' && !escapedClose) {
        i++
        continue
      }
      if (c === '(') depth++
      if (c !== ')' && !escapedClose) continue
      if (depth) {
        depth--
        continue
      }
      const href = webAddress(text.slice(at, i).replace(/\\([():\\])/g, '$1'))
      const label = match[1].replace(/\\([\[\]\\])/g, '$1')
      if (href && label.trim()) {
        start.lastIndex = i + (escapedClose ? 2 : 1)
        spans.push({ from: match.index, to: start.lastIndex, href, label })
      }
      break
    }
  }
  return spans
}

// Keep the clipboard's plain text (including indentation) authoritative.
// Parse rich links in an inert template, never mount clipboard markup, and
// align each label with the corresponding visible text in document order.
function richLinks(html: string, plain: string) {
  const spans: Span[] = []
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  root.querySelectorAll('script,style,noscript,iframe,object,svg').forEach((el) => el.remove())
  root.querySelectorAll('br').forEach((el) => el.replaceWith('\n'))
  const text = plain || root.textContent || ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let cursor = 0
  let last: Element | null = null
  while (walker.nextNode() && spans.length < 1024) {
    const node = walker.currentNode
    const anchor = node.parentElement?.closest('a[href]') ?? null
    if (anchor && anchor === last) continue
    last = anchor
    const label = (anchor ?? node).textContent?.trim()
    if (!label) continue
    const from = text.indexOf(label, cursor)
    if (from < 0) continue
    cursor = from + label.length
    const href = anchor && webAddress(anchor.getAttribute('href')!)
    if (href && !/[\r\n]/.test(label)) spans.push({ from, to: cursor, href, label })
  }
  return { text, spans }
}

export function readClipboard(data: DataTransfer | null) {
  return clipboardText(
    data?.getData('text/plain') || data?.getData('text/markdown') || '',
    data?.getData('text/html'),
  )
}

export function clipboardText(plain: string, html?: string, detectTextLinks = true) {
  let raw = plain.replace(/\r\n?/g, '\n')
  const spans = detectTextLinks ? markdownLinks(raw) : []
  if (html && /<a[\s>]/i.test(html)) {
    const rich = richLinks(html, raw)
    raw = rich.text
    // In some browsers the URL inside literal Markdown is itself an anchor.
    for (const span of rich.spans) {
      if (!spans.some((m) => m.from < span.to && m.to > span.from)) spans.push(span)
    }
    spans.sort((a, b) => a.from - b.from)
  }
  const links: Mark[] = []
  let text = ''
  let cursor = 0
  function appendPlain(end: number) {
    const chunk = raw.slice(cursor, end)
    if (detectTextLinks && links.length < 1024) links.push(...pastedLinks(chunk, text.length))
    text += chunk
  }
  for (const span of spans) {
    appendPlain(span.from)
    links.push({
      style: 'link',
      from: text.length,
      to: text.length + span.label.length,
      href: span.href,
    })
    text += span.label
    cursor = span.to
  }
  appendPlain(raw.length)
  // Pasting a bare URL over a selection keeps the original selected text.
  const url =
    links.length === 1 &&
    text === raw &&
    links[0].to - links[0].from === raw.trim().length &&
    webAddress(raw)
      ? links[0].href
      : undefined
  return { text, links: links.slice(0, 1024), url }
}

export function offsetLinks(links: Mark[], offset: number) {
  return links.map((m) => ({ ...m, from: m.from + offset, to: m.to + offset }))
}

// Only replace native copy if the selection actually contains a web link.
// Never serialize internal IDs, the unselected label or application markup.
export function writeClipboard(
  event: ClipboardEvent,
  text: string,
  marks: Mark[] | undefined,
  from: number,
  to: number,
  original = text,
) {
  if (event.defaultPrevented || !event.clipboardData || !marks?.length || from >= to) return false
  // Copy can run before a just-typed edit has reached the server.
  if (original !== text) {
    const { start, remove, insert } = difference(original, text)
    marks = shiftLinks(marks, start, start + remove, insert.length)
  }
  const links = marks
    .filter((m) => m.style === 'link' && m.to > from && m.from < to)
    .sort((a, b) => a.from - b.from)
  if (!links.length) return false
  const root = document.createElement('div')
  let cursor = from
  let markdown = ''
  for (const link of links) {
    const start = Math.max(link.from, cursor),
      end = Math.min(to, link.to)
    const href = link.href && webAddress(link.href)
    if (!href || start >= end) continue
    const label = text.slice(start, end)
    const before = text.slice(cursor, start)
    const a = document.createElement('a')
    a.setAttribute('href', href)
    a.textContent = label
    root.append(before, a)
    markdown +=
      before + '[' + label.replace(/[\\[\]]/g, '\\$&') + '](' + href.replace(/[()]/g, '\\$&') + ')'
    cursor = end
  }
  if (cursor === from) return false
  root.append(text.slice(cursor, to))
  markdown += text.slice(cursor, to)
  event.clipboardData.setData('text/plain', markdown)
  event.clipboardData.setData('text/html', root.innerHTML)
  event.preventDefault()
  return true
}
