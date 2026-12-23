import { linksWithin, pastedLinks, webAddress } from './webAddress'
import type { Mark, OutlineRow, Parent, Tree } from './store'

export function outline(tree: Tree, root: Parent, includeLinks = false) {
  const rows: OutlineRow[] = []
  const stack = (root ? [root] : (tree.childrenByParent.get(null) ?? []))
    .map((id) => ({ id, depth: 0 }))
    .reverse()
  while (stack.length) {
    const { id, depth } = stack.pop()!
    const { content, note, is_collapsed, is_completed, meta } = tree.nodes.get(id)!
    rows.push({
      depth,
      content,
      note,
      is_collapsed,
      is_completed,
      ...(includeLinks ? { meta: { marks: meta.marks, note_links: meta.note_links } } : {}),
    })
    const children = tree.childrenByParent.get(id) ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push({ id: children[i], depth: depth + 1 })
  }
  return rows
}

function attr(s: string) {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\t', '&#9;')
}

export function opml(rows: OutlineRow[]) {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0"><head><title>FlowCore</title></head><body>',
  ]
  let depth = 0
  for (const row of rows) {
    while (depth > row.depth) {
      parts.push('</outline>')
      depth--
    }
    parts.push(
      '<outline text="' +
        attr(row.content) +
        '" _note="' +
        attr(row.note) +
        '" _complete="' +
        row.is_completed +
        '" _collapsed="' +
        row.is_collapsed +
        '">',
    )
    depth++
  }
  parts.push('</outline>'.repeat(depth), '</body></opml>')
  return parts.join('\n')
}

export function parseOpml(xml: string) {
  if (/<!DOCTYPE/i.test(xml)) throw new Error('不支持含 DTD 的 OPML 文件')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const body = doc.querySelector('opml[version="2.0"] > body')
  if (!body || doc.querySelector('parsererror')) throw new Error('请使用有效的 OPML 2.0 文件')
  const rows: OutlineRow[] = []
  const stack = [{ element: body, depth: -1 }]
  while (stack.length) {
    const { element, depth } = stack.pop()!
    if (depth >= 0)
      rows.push({
        depth,
        content: element.getAttribute('text') ?? element.getAttribute('title') ?? '',
        note: element.getAttribute('_note') ?? element.getAttribute('note') ?? '',
        is_completed: ['true', '1'].includes(element.getAttribute('_complete') ?? ''),
        is_collapsed: element.getAttribute('_collapsed') === 'true',
      })
    for (let child = element.lastElementChild; child; child = child.previousElementSibling) {
      if (child.tagName === 'outline') stack.push({ element: child, depth: depth + 1 })
    }
  }
  return rows
}

export function markdown(rows: OutlineRow[]) {
  const lines: string[] = []
  for (const row of rows) {
    const indent = '  '.repeat(row.depth)
    const text = markdownField(row.content, row.meta?.marks, (s) =>
      s.replaceAll('\\', '\\\\').replaceAll('\n', '\\n'),
    )
    lines.push(indent + '- [' + (row.is_completed ? 'x' : ' ') + '] ' + text)
    if (row.note) {
      const note = markdownField(row.note, row.meta?.note_links, (s) => s)
      for (const line of note.split('\n')) lines.push(indent + '  > ' + line)
    }
  }
  return lines.join('\n') + '\n'
}

function markdownField(text: string, marks: Mark[] | undefined, escape: (text: string) => string) {
  const links = marks?.filter((mark) => mark.style === 'link').sort((a, b) => a.from - b.from) ?? []
  let from = 0
  let result = ''
  for (const link of links) {
    const href = link.href && webAddress(link.href)
    if (!href || link.from < from || link.to > text.length || link.to <= link.from) continue
    const label = text
      .slice(link.from, link.to)
      .replace(/[\\[\]]/g, '\\$&')
      .replaceAll('\n', ' ')
    result +=
      escape(text.slice(from, link.from)) + '[' + label + '](' + href.replace(/[()]/g, '\\$&') + ')'
    from = link.to
  }
  return result + escape(text.slice(from))
}

export function parseMarkdown(text: string, clipboard = false, day?: string, pasted?: Mark[]) {
  const rows: OutlineRow[] = []
  const indents: number[] = []
  let noteLines = 0
  let offset = text.startsWith('\uFEFF') ? 1 : 0
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const lineEnd = offset + raw.length
    offset = lineEnd + (text[lineEnd] === '\r' ? 2 : 1)
    if (!raw.trim()) continue
    const line = raw.replace(/^\s+/, (s) => s.replaceAll('\t', '    '))
    const note = line.match(/^\s*>\s?(.*)$/)
    if (note && rows.length && (!clipboard || /^\s/.test(line))) {
      const row = rows[rows.length - 1]
      row.note += (noteLines++ ? '\n' : '') + note[1]
      if (clipboard) {
        const links = pasted
          ? linksWithin(pasted, lineEnd - note[1].length, note[1].length)
          : pastedLinks(note[1])
        if (links.length) {
          const base = row.note.length - note[1].length
          const mapped = links.map((m) => ({ ...m, from: m.from + base, to: m.to + base }))
          row.meta = {
            ...row.meta,
            note_links: [...(row.meta?.note_links ?? []), ...mapped].slice(0, 1024),
          }
        }
      }
      continue
    }
    noteLines = 0
    const [, pad, check, value] = line.match(
      /^(\s*)(?:(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\](?: |$))?)?(.*)$/,
    )!
    while (indents.length && pad.length <= indents[indents.length - 1]) indents.pop()
    const kind = !clipboard
      ? undefined
      : check !== undefined
        ? 'todo'
        : /^#{1,6}\s/.test(value)
          ? 'heading'
          : /^>\s/.test(value)
            ? 'quote'
            : undefined
    rows.push({
      depth: indents.length,
      ...(kind || (day && !indents.length)
        ? { meta: { kind, date: indents.length ? undefined : day } }
        : {}),
      content: clipboard
        ? kind === 'heading' || kind === 'quote'
          ? value.replace(/^(?:#{1,6}|>)\s+/, '')
          : value
        : value.replace(/\\(\\|n)/g, (_, c) => (c === 'n' ? '\n' : '\\')),
      note: '',
      is_completed: check?.toLowerCase() === 'x',
      is_collapsed: false,
    })
    if (clipboard) {
      const row = rows[rows.length - 1]
      const marks = pasted
        ? linksWithin(pasted, lineEnd - row.content.length, row.content.length)
        : pastedLinks(row.content)
      if (marks.length) row.meta = { ...row.meta, marks }
    }
    indents.push(pad.length)
  }
  return rows
}

export function download(tree: Tree, root: Parent, format: 'md' | 'opml') {
  const rows = outline(tree, root)
  const blob = new Blob([format === 'md' ? markdown(rows) : opml(rows)], {
    type: format === 'md' ? 'text/markdown' : 'text/xml',
  })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'FlowCore.' + format
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
