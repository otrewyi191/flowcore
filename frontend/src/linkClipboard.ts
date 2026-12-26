import type { Mark } from './store'
import { difference } from './realtime'
import { pastedLinks, shiftLinks, webAddress } from './webAddress'
import { appendFormatted, markdownField } from './formats'
import { colorValue, fontValue } from './markStyles'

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
function elementMarks(element: Element | null): Map<Mark['style'], string | undefined> {
  const marks = new Map<Mark['style'], string | undefined>()
  function add(style: Mark['style'], value?: string) {
    if (!marks.has(style)) marks.set(style, value)
  }
  let bold: boolean | undefined
  let italic: boolean | undefined
  for (let el = element; el instanceof HTMLElement; el = el.parentElement) {
    const { style, tagName, classList } = el
    if (
      bold === undefined &&
      (style.fontWeight || /^(B|STRONG)$/.test(tagName) || classList.contains('fmt-bold'))
    ) {
      bold = style.fontWeight
        ? style.fontWeight === 'bold' || style.fontWeight === 'bolder' || Number(style.fontWeight) >= 600
        : true
    }
    if (
      italic === undefined &&
      (style.fontStyle || /^(I|EM)$/.test(tagName) || classList.contains('fmt-italic'))
    ) {
      italic = style.fontStyle ? /^(italic|oblique)/.test(style.fontStyle) : true
    }
    const decoration = style.textDecorationLine || style.textDecoration
    if (tagName === 'U' || classList.contains('fmt-underline') || decoration.includes('underline')) add('underline')
    if (/^(S|DEL|STRIKE)$/.test(tagName) || classList.contains('fmt-strike') || decoration.includes('line-through')) add('strike')
    if ((tagName === 'CODE' && !el.parentElement?.classList.contains('note-code')) || classList.contains('fmt-code')) add('code')
    for (const color of ['red', 'green', 'blue', 'purple'] as const)
      if (classList.contains('fmt-' + color)) add(color)
    const color = !marks.has('color') &&
      colorValue(style.color || (tagName === 'FONT' ? el.getAttribute('color') ?? '' : ''))
    if (color) add('color', color)
    const background = !marks.has('background') && colorValue(style.backgroundColor)
    if (background && background !== '#ffffff') add('background', background)
    if (tagName === 'MARK' || classList.contains('fmt-highlight') || classList.contains('bc-yellow')) {
      if (!background && !marks.has('background')) add('highlight')
    }
    const font = fontValue(style.fontFamily || (tagName === 'FONT' ? el.getAttribute('face') ?? '' : ''))
    if (font) add('font', font)
  }
  if (bold) add('bold')
  if (italic) add('italic')
  return marks
}

function richClipboard(html: string, plain: string) {
  const spans: Span[] = []
  const marks: Mark[] = []
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  root.querySelectorAll('script,style,noscript,iframe,object,svg').forEach((el) => el.remove())
  root.querySelectorAll('br').forEach((el) => el.replaceWith('\n'))
  const text = plain || root.textContent || ''
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let cursor = 0
  let styleCursor = 0
  let last: Element | null = null
  while (walker.nextNode() && spans.length < 1024) {
    const node = walker.currentNode
    const value = node.textContent ?? ''
    if (value.trim() && marks.length < 1024) {
      const exact = text.indexOf(value, styleCursor)
      const label = exact >= 0 ? value : value.trim()
      const from = exact >= 0 ? exact : text.indexOf(label, styleCursor)
      if (from >= 0) {
        styleCursor = from + label.length
        for (const [style, detail] of elementMarks(node.parentElement))
          marks.push({ from, to: styleCursor, style, ...(detail && { value: detail }) })
      }
    }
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
  return { text, spans, marks }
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
  const rich = html ? richClipboard(html, raw) : undefined
  if (rich) {
    raw = rich.text
    // In some browsers the URL inside literal Markdown is itself an anchor.
    for (const span of rich.spans) {
      if (!spans.some((m) => m.from < span.to && m.to > span.from)) spans.push(span)
    }
    spans.sort((a, b) => a.from - b.from)
  }
  const links: Mark[] = []
  const formats: Mark[] = []
  let text = ''
  let cursor = 0
  function keepFormats(from: number, to: number) {
    if (!rich || from >= to) return
    for (const mark of rich.marks) {
      const start = Math.max(mark.from, from)
      const end = Math.min(mark.to, to)
      if (start >= end) continue
      formats.push({ ...mark, from: text.length + start - from, to: text.length + end - from })
    }
  }
  function appendPlain(end: number) {
    const chunk = raw.slice(cursor, end)
    if (detectTextLinks && links.length < 1024) links.push(...pastedLinks(chunk, text.length))
    keepFormats(cursor, end)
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
    const source = raw.indexOf(span.label, span.from)
    if (source >= span.from && source + span.label.length <= span.to)
      keepFormats(source, source + span.label.length)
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
  // Adjacent HTML spans often repeat inherited font and color.
  const merged = new Map<string, Mark>()
  const marks = [...links]
  for (const mark of formats) {
    const key = mark.style + ':' + (mark.value ?? '')
    const previous = merged.get(key)
    if (previous?.to === mark.from) previous.to = mark.to
    else {
      merged.set(key, mark)
      marks.push(mark)
    }
  }
  return { text, marks: marks.slice(0, 1024), url }
}

export function offsetMarks(links: Mark[], offset: number) {
  return links.map((m) => ({ ...m, from: m.from + offset, to: m.to + offset }))
}

// Copy selected marks together with the rendered text.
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
  const selected = marks.filter((m) => m.to > from && m.from < to).map((m) => ({
    ...m,
    from: Math.max(m.from, from) - from,
    to: Math.min(m.to, to) - from,
  }))
  if (!selected.length) return false
  const root = document.createElement('div')
  const value = text.slice(from, to)
  appendFormatted(root, value, selected, false)
  event.clipboardData.setData('text/plain', markdownField(value, selected, (s) => s))
  event.clipboardData.setData('text/html', root.innerHTML)
  event.preventDefault()
  return true
}
