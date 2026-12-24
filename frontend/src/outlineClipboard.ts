import { formattedHtml, parseMarkdown, plainText } from './formats'
import { clipboardText, readClipboard } from './linkClipboard'
import type { OutlineRow } from './store'

const listItem = /^(?:[-*+•]|\d+[.)])\s+/
const titleAndList = /^([^\n]+)\n(?:[ \t]*\n)*(?=(?:[-*+•]|\d+[.)])\s)/

function htmlRow(title: Element | null, remark: Element | null, depth: number, completed: boolean) {
  const content = clipboardText(title?.textContent ?? '', title?.innerHTML, false)
  const note = clipboardText(remark?.textContent ?? '', remark?.innerHTML, false)
  return {
    depth,
    content: content.text,
    note: note.text,
    is_collapsed: false,
    is_completed: completed,
    meta: { marks: content.marks, note_links: note.marks },
  }
}

function treeRows(fragment: DocumentFragment) {
  const rows: OutlineRow[] = []
  const levels: number[] = []
  for (const item of fragment.querySelectorAll('.row[role="treeitem"][aria-level]')) {
    const level = Number(item.getAttribute('aria-level'))
    if (!Number.isInteger(level) || level < 1) continue
    const title = item.querySelector(':scope > .body > :is(.preview, .editor)')
    const remark = item.querySelector(':scope > .body > .note')
    if (!title && !remark) continue
    title?.querySelectorAll('.node-link,.placeholder').forEach((widget) => widget.remove())
    while (levels.length && level <= levels.at(-1)!) levels.pop()
    const row = htmlRow(title, remark, levels.length, item.classList.contains('done'))
    rows.push(row)
    levels.push(level)
  }
  return rows
}

function workflowyRows(fragment: DocumentFragment) {
  const rows: OutlineRow[] = []
  const depths = new Map<Element, number>()
  for (const item of fragment.querySelectorAll('.project:not(.root)')) {
    const title = item.querySelector(':scope > .name .content')
    const note = item.querySelector(':scope > .notes .content, :scope > .name .note')
    if (!title && !note) continue
    const parent = item.parentElement?.closest('.project')
    const depth = (parent ? (depths.get(parent) ?? -1) : -1) + 1
    const row = htmlRow(title, note, depth, item.classList.contains('done'))
    depths.set(item, depth)
    rows.push(row)
  }
  return rows
}

function htmlOutline(html: string) {
  const template = document.createElement('template')
  template.innerHTML = html
  const dom = template.content
  dom.querySelectorAll('script,style,noscript,iframe,object,svg').forEach((el) => el.remove())
  dom.querySelectorAll('br').forEach((el) => el.replaceWith('\n'))
  const tree = treeRows(dom)
  if (tree.length) return { own: true, rows: tree }
  const projects = workflowyRows(dom)
  if (projects.some((row) => row.depth)) return { own: true, rows: projects }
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
    const content = clipboardText(
      own ? value : value.trim(),
      own ? body.firstElementChild?.innerHTML ?? body.innerHTML : body.innerHTML,
      !own,
    )
    depths.set(item, depth)
    rows.push({
      depth,
      content: content.text,
      note: note.text,
      is_collapsed: false,
      is_completed: own && body.firstElementChild?.tagName === 'S',
      meta:
        content.marks.length || note.marks.length
          ? { marks: content.marks, note_links: note.marks }
          : undefined,
    })
  }
  // Formatted outlines can place the title beside the list instead of in a list item.
  const lists = Array.from(dom.querySelectorAll('ul,ol')).filter(
    (list) => !list.parentElement?.closest('ul,ol'),
  )
  const list = lists[0]
  const title = list?.previousElementSibling
  // WorkFlowy can omit the title of a copied empty root with one child.
  const omittedRoot =
    !own && lists.length === 1 && dom.firstElementChild === list && dom.childElementCount === 1 &&
    list.childElementCount === 1 && !!list.querySelector(':scope > li > .name > .innerContentContainer')
  if (
    rows.length &&
    lists.length === 1 &&
    (omittedRoot || title?.matches('h1,h2,h3,h4,h5,h6,p,span.name')) &&
    !list.nextElementSibling
  ) {
    const heading = clipboardText(title?.textContent?.trim() ?? '', title?.innerHTML)
    if (heading.text || omittedRoot || title?.matches('span.name')) {
      for (const row of rows) row.depth++
      rows.unshift({
        depth: 0,
        content: heading.text,
        note: '',
        is_collapsed: false,
        is_completed: false,
        meta: { marks: heading.marks },
      })
    }
  }
  return { own, rows }
}

export function pastedOutline(
  data: DataTransfer | null,
  { text, marks }: ReturnType<typeof readClipboard>,
  day?: string,
) {
  const structuredText = /\n/.test(text.trim()) || /^[ \t]*[-*+•][ \t]+\n?$/.test(text)
  // Substitute Unicode bullets without moving the link offsets.
  const plain = structuredText ? text.replace(/^(\s*)•(?=[ \t])/gm, '$1-') : text
  let rows = structuredText ? parseMarkdown(plain, true, undefined, marks) : []
  // A copied heading can be a bare line followed by a list.
  const title = plain.match(titleAndList)
  if (title && !/^\s/.test(title[1]) && !listItem.test(title[1])) {
    const list = plain.slice(title[0].length).split('\n')
    if (list.every((line) => !line.trim() || /^\s/.test(line) || listItem.test(line)))
      for (const row of rows.slice(1)) row.depth++
  }

  const html = data?.getData('text/html')
  if (html && /<(?:ul|ol)[\s>]|\baria-level=|\bproject\b/i.test(html)) {
    const rich = htmlOutline(html)
    const restoresNesting =
      !rows.some((row) => row.depth) &&
      rich.rows.length >= rows.length &&
      (!rows.length || rich.rows.some((row) => row.depth || (!row.content && !row.note)))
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

export function outlineSelection(scope: HTMLElement) {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!scope.contains(range.commonAncestorContainer)) return
  function rowAt(node: Node) {
    return (node instanceof Element ? node : node.parentElement)?.closest('.row[role="treeitem"]')
  }
  const first = rowAt(range.startContainer)
  const last = rowAt(range.endContainer)
  if (first && last && first !== last) return range
}

export function copyOutlineSelection(event: ClipboardEvent, scope: HTMLElement) {
  if (event.defaultPrevented || !event.clipboardData) return
  const range = outlineSelection(scope)
  if (!range) return
  const rows = treeRows(range.cloneContents())
  if (rows.length > 1) writeOutlineClipboard(event, rows)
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
