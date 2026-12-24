import { webLinkAttrs } from './webAddress'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Bold,
  Italic,
  Highlighter,
  RemoveFormatting,
  Underline,
  Strikethrough,
  Code,
} from 'lucide-react'
import type { Editor } from '@tiptap/react'
import { metadata, type Item, type Style, type Mark } from './store'
import { markStyle } from './markStyles'

export const styles = [
  'bold',
  'italic',
  'highlight',
  'underline',
  'strike',
  'code',
  'red',
  'green',
  'blue',
  'purple',
] as const
const labels = ['加粗', '斜体', '高亮', '下划线', '删除线', '行内代码', '红色', '绿色', '蓝色', '紫色']
function isColor(style: Style) {
  return ['red', 'blue', 'green', 'purple', 'color'].includes(style)
}
export function format(id: string, style: Exclude<Style, 'link'> | 'clear', from = 0, to?: number) {
  metadata(id, (n) => {
    const hi = Math.min(to ?? n.content.length, n.content.length)
    const old = n.meta.marks
    if (hi <= from) return {}
    const off = old.some((m) => m.style === style && m.from <= from && m.to >= hi)
    const marks: Mark[] = []
    for (const m of old) {
      if (
        m.from >= hi ||
        m.to <= from ||
        (style !== 'clear' && style !== m.style && !(isColor(style) && isColor(m.style)))
      ) {
        marks.push(m)
        continue
      }
      if (m.from < from) marks.push({ ...m, to: from })
      if (m.to > hi) marks.push({ ...m, from: hi })
    }
    if (!off && style !== 'clear') marks.push({ from, to: hi, style })
    return { marks }
  })
}
export function formatted(node: Item, text: string, start: number, marks: Mark[] = node.meta.marks) {
  if (!marks.length) return text
  const end = start + text.length
  const cuts = [
    ...new Set([
      start,
      end,
      ...marks.flatMap((m) => [m.from, m.to]).filter((i) => i > start && i < end),
    ]),
  ].sort((a, b) => a - b)
  const runs: { from: number; link?: Mark; children: ReactNode[] }[] = []
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1],
      to = cuts[i]
    const covering = marks.filter((m) => m.from <= from && m.to >= to)
    const classes = covering
      .filter((m) => m.style !== 'link')
      .map((m) => 'fmt-' + m.style)
      .join(' ')
    const link = covering.find((m) => m.style === 'link')
    const value = text.slice(from - start, to - start)
    const last = runs.at(-1)
    if (!last || last.link !== link) runs.push({ from, link, children: [] })
    runs.at(-1)!.children.push(
      <span key={from} className={classes} style={Object.assign({}, ...covering.map(markStyle))}>
        {value}
      </span>,
    )
  }
  return runs.map(({ from, link, children }) => {
    const attrs = link && webLinkAttrs(node.id, link)
    return attrs ? (
      <a key={from} className="web-link fmt-link" {...attrs} onClick={(e) => e.stopPropagation()}>
        {children}
      </a>
    ) : (
      children
    )
  })
}
export function StyleButtons({
  node,
  from = 0,
  to = node.content.length,
}: {
  node: Item
  from?: number
  to?: number
}) {
  return (
    <div className="style-buttons" onMouseDown={(e) => e.preventDefault()}>
      {styles.map((style, i) => (
        <button
          key={style}
          aria-label={labels[i]}
          title={labels[i]}
          aria-pressed={node.meta.marks.some((m) => m.style === style && m.from <= from && m.to >= to)}
          onClick={() => format(node.id, style, from, to)}
        >
          {style === 'bold' ? (
            <Bold />
          ) : style === 'italic' ? (
            <Italic />
          ) : style === 'highlight' ? (
            <Highlighter />
          ) : style === 'underline' ? (
            <Underline />
          ) : style === 'strike' ? (
            <Strikethrough />
          ) : style === 'code' ? (
            <Code />
          ) : (
            <b className={'fmt-' + style}>A</b>
          )}
        </button>
      ))}
      <button aria-label="清除样式" title="清除样式" onClick={() => format(node.id, 'clear', from, to)}>
        <RemoveFormatting />
      </button>
    </div>
  )
}
export function SelectionTools({ editor, node }: { editor: Editor; node: Item }) {
  const [range, show] = useState<{ from: number; to: number; left: number; top: number }>()
  useLayoutEffect(() => {
    const dom = editor.view.dom
    const close = () => show(undefined)
    function open(event: Event) {
      if (editor.isDestroyed || editor.view.composing || !editor.isFocused) return
      const { from, to } = editor.state.selection
      if (from === to) return
      event.preventDefault()
      event.stopPropagation()
      const p = editor.view.coordsAtPos(from)
      show({
        from: from - 1,
        to: to - 1,
        left: Math.max(6, Math.min(innerWidth - 388, p.left)),
        top: p.top < 58 ? p.bottom + 8 : p.top - 48,
      })
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event)
    }
    function pointer(event: PointerEvent) {
      if (!(event.target as Element).closest('.selection-tools')) close()
    }
    dom.addEventListener('contextmenu', open)
    dom.addEventListener('keydown', keyboard)
    editor.on('selectionUpdate', close).on('blur', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('pointerdown', pointer, true)
    return () => {
      dom.removeEventListener('contextmenu', open)
      dom.removeEventListener('keydown', keyboard)
      editor.off('selectionUpdate', close).off('blur', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('pointerdown', pointer, true)
    }
  }, [editor])
  if (!range) return null
  return createPortal(
    <div className="selection-tools" style={{ left: range.left, top: range.top }}>
      <StyleButtons node={node} from={range.from} to={range.to} />
    </div>,
    document.body,
  )
}
