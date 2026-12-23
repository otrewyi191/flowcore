import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from '@tiptap/pm/view'
import { useStore, tagPattern } from './store'

type Suggestions = {
  view: EditorView
  start: number
  prefix: string
  choices: [string, number][]
  index: number
  x: number
  y: number
  height: number
}

export function useTagSuggestions() {
  const [menu, render] = useState<Suggestions>()
  const active = useRef<Suggestions | undefined>(undefined)
  const list = useRef<HTMLDivElement>(null)
  function show(next?: Suggestions) {
    if (next === active.current) return
    active.current = next
    render(next)
  }
  function close() {
    show()
  }
  useLayoutEffect(() => {
    if (!menu) return
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    function scroll(e: Event) {
      if (e.target !== list.current) close()
    }
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  function update(view: EditorView) {
    if (view.isDestroyed || view.composing || !view.hasFocus()) return close()
    const { selection, doc } = view.state
    if (!selection.empty) return close()
    const offset = selection.from - 1
    const prefix = doc.textContent.slice(0, offset).match(/[#@][\p{L}\p{N}\p{M}_-]*$/u)?.[0]
    if (!prefix || /^[\p{L}\p{N}\p{M}_-]/u.test(doc.textContent.slice(offset))) return close()
    const key = prefix.toLowerCase()
    const counts = new Map<string, number>()
    for (const n of useStore.getState().nodes.values()) {
      for (const t of new Set((n.content + ' ' + n.note).match(tagPattern))) {
        if (t.length > prefix.length && t.toLowerCase().startsWith(key))
          counts.set(t, (counts.get(t) ?? 0) + 1)
      }
    }
    const choices = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10)
    if (!choices.length) return close()
    const box = view.coordsAtPos(selection.from)
    const viewport = window.visualViewport
    const left = viewport?.offsetLeft ?? 0
    const top = viewport?.offsetTop ?? 0
    const bottom = top + (viewport?.height ?? innerHeight)
    const below = bottom - box.bottom - 14
    const above = box.top - top - 14
    const flip = below < 196 && above > below
    const height = Math.min(196, Math.max(50, flip ? above : below))
    const y = flip ? box.top - 6 : box.bottom + 6
    const x = Math.max(left + 8, Math.min(box.left, left + (viewport?.width ?? innerWidth) - 253))
    show({
      view,
      start: selection.from - prefix.length,
      prefix,
      choices,
      index: 0,
      x,
      y,
      height: flip ? -height : height,
    })
  }
  function choose(index: number) {
    const m = active.current
    close()
    if (!m || m.view.isDestroyed || m.view.composing) return
    const { state } = m.view
    const end = m.start + m.prefix.length
    if (
      !state.selection.empty ||
      state.selection.from !== end ||
      state.doc.textBetween(m.start, end) !== m.prefix
    )
      return
    const tag = m.choices[index][0]
    const space = /^\s/u.test(state.doc.textContent.slice(end - 1)) ? '' : ' '
    m.view.dispatch(state.tr.insertText(tag + space, m.start, end))
    m.view.focus()
  }
  function key(event: KeyboardEvent) {
    const m = active.current
    if (!m || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
    if (event.key === 'Escape') close()
    else if (event.key === 'Tab' || event.key === 'Enter') choose(m.index)
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const n = m.choices.length
      show({ ...m, index: (m.index + (event.key === 'ArrowDown' ? 1 : n - 1)) % n })
    } else return false
    event.preventDefault()
    return true
  }
  const popup =
    menu &&
    createPortal(
      <div
        ref={list}
        className="suggest-tags"
        role="listbox"
        aria-label="标签候选"
        style={{
          left: menu.x,
          top: menu.y,
          maxHeight: Math.abs(menu.height),
          transform: menu.height < 0 ? 'translateY(-100%)' : undefined,
        }}
      >
        {menu.choices.map(([tag, count], i) => (
          <button
            role="option"
            aria-selected={i === menu.index}
            key={tag}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => choose(i)}
          >
            <span className="truncate">{tag}</span>
            <small>{count}</small>
          </button>
        ))}
      </div>,
      document.body,
    )
  return { popup, update, close, key }
}
