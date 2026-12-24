import { formattedHtml, parseMarkdown, plainText } from './formats'
import { clipboardText, readClipboard } from './linkClipboard'
import type { OutlineRow } from './store'

const listItem = /^(?:[-*+•]|\d+[.)])\s+/
const titleAndList = /^([^\n]+)\n[ \t]*\n+(?=(?:[-*+•]|\d+[.)])\s)/

function htmlOutline(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  const dom = template.content
  dom.querySelectorAll('script,style,noscript,iframe,object,svg').forEach((el) => el.remove())
  dom.querySelectorAll('br').forEach((el) => el.replaceWith('\n'))
  const depths = new Map<Element, number>()
  const rows: OutlineRow[] = []
  const own = !!dom.querySelector('ul[data-flowcore-outline]')
  for (const item of dom.querySelectorAll('ul > li, ol > li')) {
    const parent = item.parentElement?.closest('li')
    const depth = parent ? (depths.get(parent) ?? -1) + 1 : 0
    const body = item.cloneNode(true) as HTMLElement
    body.querySelectorAll('ul,ol').forEach((list) => list.remove())
    const remark = own ? body.querySelector(':scope > [data-flowcore-note]') : null
    const note = clipboardText(remark?.textContent ?? '', remark?.innerHTML, false)
    remark?.remove()
    const value = body.textContent ?? ''
    const content = clipboardText(own ? value : value.trim(), body.innerHTML, !own)
    if (!own && !content.text) continue
    depths.set(item, depth)
    rows.push({
      depth,
      content: content.text,
      note: note.text,
      is_collapsed: false,
      is_completed: own && body.firstElementChild?.tagName === 'S',
      meta:
        content.links.length || note.links.length
          ? { marks: content.links, note_links: note.links }
          : undefined,
    })
  }
  return { own, rows }
}

export function pastedOutline(
  data: DataTransfer | null,
  { text, links }: ReturnType<typeof readClipboard>,
  day?: string,
) {
  const multiline = /\n/.test(text.trim())
  // Substitute Unicode bullets without moving the link offsets.
  const plain = multiline ? text.replace(/^(\s*)•(?=[ \t])/gm, '$1-') : text
  let rows = multiline ? parseMarkdown(plain, true, undefined, links) : []
  // A copied heading can be a bare line followed by a blank line and a list.
  const title = plain.match(titleAndList)
  if (title && !/^\s/.test(title[1]) && !listItem.test(title[1])) {
    const list = plain.slice(title[0].length).split('\n')
    if (list.every((line) => !line.trim() || /^\s/.test(line) || listItem.test(line)))
      for (const row of rows.slice(1)) row.depth++
  }

  const html = data?.getData('text/html')
  if (html && /<(?:ul|ol)[\s>]/i.test(html)) {
    const rich = htmlOutline(html)
    const restoresNesting =
      !rows.some((row) => row.depth) &&
      rich.rows.length >= rows.length &&
      (!rows.length || rich.rows.some((row) => row.depth))
    if (rich.rows.length && (rich.own || restoresNesting)) rows = rich.rows
  }
  if (day) {
    for (const row of rows)
      if (!row.depth) row.meta = { ...row.meta, date: day }
  }
  return rows
}

function outlineFormats(rows: OutlineRow[]) {
  return {
    'text/plain': plainText(rows, true),
    'text/html': formattedHtml(rows, true),
  }
}

export function writeOutlineClipboard(event: ClipboardEvent, rows: OutlineRow[]) {
  if (event.defaultPrevented || !event.clipboardData || !rows.length) return false
  for (const [type, value] of Object.entries(outlineFormats(rows)))
    event.clipboardData.setData(type, value)
  event.preventDefault()
  return true
}

export async function copyOutline(rows: OutlineRow[]) {
  if (!rows.length) return
  const previous = document.activeElement
  const field = document.createElement('textarea')
  field.value = ' '
  field.style.cssText = 'position:fixed;opacity:0'
  field.tabIndex = -1
  const container = document.querySelector('dialog[open]') ?? document.body
  container.append(field)
  field.select()
  let written = false
  function copy(event: ClipboardEvent) {
    if (event.target === field) written = writeOutlineClipboard(event, rows)
  }
  document.addEventListener('copy', copy)
  try {
    if (document.execCommand('copy') && written) return
  } catch {
    // Try the asynchronous clipboard API on secure origins.
  } finally {
    document.removeEventListener('copy', copy)
    field.remove()
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
  }
  const blobs = Object.entries(outlineFormats(rows)).map(([type, value]) => [
    type,
    new Blob([value], { type }),
  ])
  if (!navigator.clipboard?.write) throw new Error('无法复制笔记内容')
  await navigator.clipboard.write([new ClipboardItem(Object.fromEntries(blobs))])
}
