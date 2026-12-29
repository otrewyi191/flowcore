import { offsetMarks, readClipboard, textOffset, writeClipboard } from './linkClipboard'
import { useLinkShortcut } from './WebLinks'
import { linkShortcut } from './shortcuts'
import FirstChild from './FirstChild'
import { inlineMatches, tagClass } from './tags'
import { usePane } from './Panes'
import { Sparkles } from 'lucide-react'
import {
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  CalendarDays,
  Check,
  CalendarPlus,
  CalendarClock,
  Copy,
  Ellipsis,
  Trash2,
  Undo2,
  Inbox,
  ChevronRight,
  CornerDownRight,
  FilePlus2,
  Plus,
  SearchX,
  Upload,
} from 'lucide-react'
import Editor, { type Command, type Selection } from './Editor'
import { NoteCode } from './NoteCode'
import {
  ancestors,
  appendInstantly,
  copyBranch,
  dayKey,
  localFold,
  linkOnBoundary,
  pasteMarks,
  mirror,
  edit,
  finishComposition,
  flush,
  mutate,
  patch,
  useStore,
  type Item,
  type Line,
  type Parent,
  type Tree,
} from './store'

import { useNavigation } from './Navigation'
import { Badges, Todo } from './Tasks'
import { formatted } from './Formatting'
import { LinkedText } from './Links'
import { YouTubePreviews } from './YouTube'
import { attachmentDropTarget, clipboardImages, ImageAttachments, uploadPastedImages } from './ImageAttachments'
import { More, removeLine, useCommands } from './Commands'
import { beginComposition } from './realtime'
import type { Access } from './Access'
import { nextWeekKey } from './query'
import { copyOutlineSelection, outlineSelection } from './outlineClipboard'
interface Props {
  access: Access
  tree: Tree
  lines: Line[]
  expanded: Set<string>
  toggleRef: (key: string) => void
  childrenOf: (parent: Parent) => Line[]
  dailyChildren: (parent: Parent) => Line[]
  day?: string
  journal: boolean
  firstChild: boolean
  highlight?: string
  root: Parent
  inbox: boolean
  searching: boolean
  zoom: (id: Parent) => void
  filter: (tag: string) => void
  focusSearch: () => void
  files: () => void
  selected: Selection | null
  select: React.Dispatch<React.SetStateAction<Selection | null>>
  add: () => void
}

const swipeDistance = 65

function clearCompletionPreview(row: HTMLElement) {
  row.removeAttribute('data-completion-preview')
  row.removeAttribute('data-completion-ready')
  row.style.removeProperty('--completion-swipe')
}
type Drop = {
  hovered: string
  marker: string
  edge: 'before' | 'after'
  depth: number
  parent_id: Parent
  before_id: Parent
}

export function previewSelection(event: MouseEvent<HTMLElement>) {
  const root = event.currentTarget
  const selection = window.getSelection()
  if (selection?.rangeCount && !selection.isCollapsed) {
    const picked = selection.getRangeAt(0)
    if (root.contains(picked.commonAncestorContainer)) {
      return {
        offset: textOffset(root, picked.startContainer, picked.startOffset),
        end: textOffset(root, picked.endContainer, picked.endOffset),
      }
    }
  }
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const point = doc.caretPositionFromPoint?.(event.clientX, event.clientY)
  return point && root.contains(point.offsetNode)
    ? { offset: textOffset(root, point.offsetNode, point.offset) }
    : {}
}

export function Preview({
  value,
  filter,
  node,
  start = 0,
  note = false,
}: {
  value: string
  filter: Props['filter']
  node?: Item
  start?: number
  note?: boolean
}) {
  const { activeTags } = useNavigation()
  const marks = (note ? node?.meta.note_links : node?.meta.marks) ?? []
  const render = (text: string, offset: number) =>
    node ? formatted(node, text, start + offset, marks) : text
  const parts = []
  let at = 0
  for (const match of inlineMatches(value, marks, start)) {
    const text = match[0]
    if (match.index > at) parts.push(render(value.slice(at, match.index), at))
    const label = render(text, match.index)
    parts.push(
      <button
        key={match.index}
        className={tagClass(text, activeTags)}
        onClick={(e) => {
          e.stopPropagation()
          filter(text)
        }}
      >
        {label}
      </button>,
    )
    at = match.index + text.length
  }
  if (at < value.length) parts.push(render(value.slice(at), at))
  return parts
}

export function NotePreview({ node, filter, className, edit }: {
  node: Item
  filter: Props['filter']
  className: string
  edit?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const newline = node.note.indexOf('\n')
  const first = newline < 0 ? node.note : node.note.slice(0, newline)
  const rest = newline < 0 ? '' : node.note.slice(newline)
  const prose = (value: string, start: number) =>
    <Preview node={node} note value={value} start={start} filter={filter} />
  return (
    <div
      className={className + ' note-preview'}
      tabIndex={0}
      onClick={(event) => {
        if ((event.target as Element).closest('a,button')) return
        if (edit) edit()
        else {
          event.currentTarget.focus({ preventScroll: true })
          setExpanded(true)
        }
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.key !== 'Enter' || event.nativeEvent.isComposing ||
          event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return
        event.preventDefault()
        if (edit) edit()
        else setExpanded(true)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false)
      }}
    >
      {expanded ? <NoteCode text={node.note} prose={prose} /> : (
        <>
          <span className="note-first-line" data-continued={rest ? '' : undefined}>{prose(first, 0)}</span>
          {/* Cross-row outline copies read the full remark from this element. */}
          {rest && <span hidden>{prose(rest, first.length)}</span>}
        </>
      )}
    </div>
  )
}

export function Note({ node, close }: { node: Item; close: () => void }) {
  const field = useRef<HTMLTextAreaElement | null>(null)
  const held = useRef(false)
  const openLink = useLinkShortcut()
  useLayoutEffect(
    () => () => {
      finishComposition(node.id)
      flush()
    },
    [node.id],
  )
  useLayoutEffect(() => {
    const el = field.current
    if (!el || el.value === node.note) return
    const start = el.selectionStart
    el.value = node.note
    el.setSelectionRange(start, start)
    resize(el)
  }, [node.note])
  const resize = (el: HTMLTextAreaElement | null) => {
    if (el) {
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 'px'
    }
  }
  return <>
    <textarea
      ref={(el) => {
        field.current = el
        resize(el)
      }}
      rows={1}
      aria-label="编辑备注"
      data-note-editor
      autoFocus
      placeholder="填写备注…"
      onCompositionStart={() => beginComposition(node)}
      onCompositionEnd={() => window.requestAnimationFrame(() => finishComposition(node.id))}
      defaultValue={node.note}
      onCopy={(e) => {
        const el = e.currentTarget
        writeClipboard(
          e.nativeEvent,
          el.value,
          node.meta.note_links,
          el.selectionStart,
          el.selectionEnd,
          node.note,
        )
      }}
      onPaste={(e) => {
        const images = clipboardImages(e.clipboardData)
        if (images.length) {
          e.preventDefault()
          void uploadPastedImages(node.id, images)
          return
        }
        const el = e.currentTarget
        const { text, marks } = readClipboard(e.clipboardData)
        if (!marks.length) return
        e.preventDefault()
        const start = el.selectionStart
        el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end')
        resize(el)
        edit(node.id, { note: el.value })
        pasteMarks(node.id, el.value, offsetMarks(marks, start), 'note')
      }}
      onBlur={() => {
        flush()
        if (!held.current) close()
      }}
      onChange={(e) => {
        const el = e.target
        const input = e.nativeEvent as InputEvent
        edit(node.id, { note: el.value })
        if (
          !input.isComposing &&
          ((input.inputType === 'insertText' && /^[ \u00a0\u3000]$/.test(input.data ?? '')) ||
            input.inputType === 'insertLineBreak')
        ) {
          linkOnBoundary(node.id, el.value, el.selectionStart - 1, 'note')
        }
        resize(el)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        const el = event.currentTarget
        if (
          event.key === 'Enter' &&
          (event.ctrlKey || event.metaKey) &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault()
          if (!event.repeat) patch(node.id, { is_completed: !node.is_completed })
          return
        }
        if (linkShortcut(event.nativeEvent)) {
          event.preventDefault()
          const { selectionStart, selectionEnd, value } = el
          if (!event.repeat)
            void openLink(
              node.id,
              'note',
              value,
              selectionStart,
              selectionEnd,
              el.getBoundingClientRect(),
              () => document.activeElement === el,
              (active) => {
                held.current = active
                if (!active) {
                  el.focus()
                  if (el.value === value) el.setSelectionRange(selectionStart, selectionEnd)
                  else {
                    const end = Math.max(0, selectionEnd + el.value.length - value.length)
                    el.setSelectionRange(end, end)
                  }
                }
              },
            )
          return
        }
        if (
          event.key === 'Escape' ||
          (event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey)
        ) {
          event.preventDefault()
          if (event.key === 'Enter' && el.selectionStart === el.selectionEnd)
            linkOnBoundary(node.id, el.value, el.selectionStart, 'note')
          el.blur()
        }
      }}
    />
    <NoteCode text={node.note} prose={() => null} />
  </>
}

function Empty({ add, files }: { add: Props['add']; files: Props['files'] }) {
  return (
    <div className="empty flex flex-col items-center">
      <svg viewBox="0 0 180 140" width="180" height="140" fill="none" aria-hidden="true">
        <ellipse cx="91" cy="121" rx="65" ry="7" fill="#eef3f2" />
        <g transform="rotate(-11 82 76)">
          <rect
            x="40"
            y="22"
            width="84"
            height="94"
            rx="10"
            fill="#dbf1eb"
            stroke="#a0d1c4"
            strokeWidth="1.5"
          />
        </g>
        <g transform="rotate(6 93 70)" strokeLinecap="round">
          <rect
            x="53"
            y="16"
            width="86"
            height="100"
            rx="10"
            fill="white"
            stroke="#8fa5a4"
            strokeWidth="1.6"
          />
          <path d="M71 35h29" stroke="#264744" strokeWidth="4" />
          <path d="M71 54h.01M83 71h.01M83 87h.01" stroke="#129781" strokeWidth="6" />
          <path d="M71 63v24" stroke="#c0d5d2" strokeWidth="1.5" />
          <path d="M82 54h38M94 71h22M94 87h16" stroke="#b3c8c7" strokeWidth="3.5" />
        </g>
        <circle cx="132" cy="101" r="18" fill="#128576" stroke="white" strokeWidth="4" />
        <path
          d="M125 101l5 5 9-10"
          stroke="#fff"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.7"
        />
        <path
          d="M25 49v10m-5-5h10m118-35v14m-7-7h14"
          stroke="#45b8a2"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </svg>
      <h2>从第一个节点开始</h2>
      <p>
        按 <kbd>Enter</kbd> 新建下一项，用 <kbd>Tab</kbd> 整理层级
      </p>
      <div className="flex gap-3 mt-6">
        <button className="primary" onClick={add}>
          <Plus />
          新建节点
        </button>
        <button className="secondary" onClick={files}>
          <Upload />
          导入文件
        </button>
      </div>
    </div>
  )
}

export default function Outline(props: Props) {
  const { tree, lines, root, searching, zoom, filter, focusSearch, selected, select, add } = props
  const { nodes, childrenByParent } = tree
  const { editable, root_node_id: shared } = props.access
  const { chosen, choose, chooseSpan } = useNavigation()
  const pane = usePane()
  const sequence = useMemo(() => {
    const result = new Map<string, number>()
    const counts: number[] = []
    for (const line of lines) {
      counts.length = line.depth + 1
      counts[line.depth] = nodes.get(line.id)?.meta.kind === 'number' ? (counts[line.depth] ?? 0) + 1 : 0
      if (counts[line.depth]) result.set(line.key, counts[line.depth])
    }
    return result
  }, [lines, nodes])
  const { show, marked, activeKey, moveDay } = useCommands()
  const duplicate = useRef(false)
  const touch = useRef<{ x: number; y: number; key: string; identifier: number } | null>(null)
  const quickTap = useRef<{ id: number; x: number; y: number; button: HTMLButtonElement } | null>(null)
  const handledTouchClick = useRef<HTMLButtonElement | null>(null)
  const [swiped, setSwiped] = useState<string>()
  const [note, setNote] = useState<Parent>(null)
  const [creating, setCreating] = useState<Parent>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const drag = useRef<Line | null>(null)
  const selectionDrag = useRef<{ pointer: number; from: string; to: string } | null>(null)
  const ignoreDragClick = useRef(false)
  function lineAt(target: EventTarget | null) {
    if (!(target instanceof Element)) return
    const row = target.closest<HTMLElement>('.row[data-index][data-id]')
    if (!row || !scroller.current?.contains(row)) return
    const line = lines[Number(row.dataset.index)]
    if (line && line.id === row.dataset.id && !line.mirror && !line.projected && line.id !== shared)
      return line
  }
  function startSelectionDrag(event: ReactPointerEvent<HTMLDivElement>) {
    ignoreDragClick.current = false
    selectionDrag.current = null
    if (
      !editable || event.pointerType !== 'mouse' || event.button !== 0 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      (event.target as Element).closest('button,input,textarea,select')
    ) return
    const line = lineAt(event.target)
    if (line) selectionDrag.current = { pointer: event.pointerId, from: line.key, to: line.key }
  }
  function dragSelection(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = selectionDrag.current
    if (!gesture || gesture.pointer !== event.pointerId || !(event.buttons & 1)) return
    const line = lineAt(document.elementFromPoint(event.clientX, event.clientY))
    if (!line || line.key === gesture.to) return
    if (!ignoreDragClick.current) {
      ignoreDragClick.current = true
      event.currentTarget.classList.add('selecting-rows')
      event.currentTarget.setPointerCapture(event.pointerId)
      select(null)
      pane.element.current?.focus({ preventScroll: true })
    }
    event.preventDefault()
    window.getSelection()?.removeAllRanges()
    gesture.to = line.key
    chooseSpan(gesture.from, gesture.to)
  }
  function endSelectionDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (selectionDrag.current?.pointer !== event.pointerId) return
    selectionDrag.current = null
    event.currentTarget.classList.remove('selecting-rows')
    if (ignoreDragClick.current) window.getSelection()?.removeAllRanges()
  }
  useEffect(() => {
    function copy(event: ClipboardEvent) {
      if (scroller.current) copyOutlineSelection(event, scroller.current)
    }
    document.addEventListener('copy', copy)
    return () => document.removeEventListener('copy', copy)
  }, [])
  const list = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => (matchMedia('(max-width:760px)').matches ? 41 : 25),
    getItemKey: (i) => lines[i].key,
    overscan: 10,
    paddingEnd: 48,
  })
  useLayoutEffect(() => {
    if (!selected) return
    const i = lines.findIndex((row) => row.key === (selected.key ?? selected.id))
    if (i >= 0) list.scrollToIndex(i, { align: 'auto' })
  }, [selected, list, lines])
  useLayoutEffect(() => {
    scroller.current?.scrollTo(0, 0)
    setSwiped(undefined)
  }, [root, searching, props.day])
  useEffect(() => {
    if (!swiped) return
    function dismiss(event: PointerEvent) {
      if (!(event.target as Element).closest('.swipe-actions')) setSwiped(undefined)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.stopPropagation()
        setSwiped(undefined)
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape, true)
    }
  }, [swiped])

  useLayoutEffect(() => {
    if (!props.highlight) return
    const index = lines.findIndex((l) => l.key === props.highlight)
    if (index >= 0) list.scrollToIndex(index, { align: 'center' })
  }, [props.highlight, list, lines])

  function move(id: string, parent_id: Parent, before_id: Parent, done?: () => void) {
    void mutate('/move', { ids: [id], parent_id, before_id }, done)
  }
  function command(
    index: number,
    action: Command,
    offset: number,
    right?: string,
    left?: string,
    expected?: string,
  ) {
    if (action === 'prev' || action === 'next') {
      const neighbor = lines[index + (action === 'prev' ? -1 : 1)]
      if (neighbor) select({ id: neighbor.id, key: neighbor.key, offset: 0 })
      return
    }
    if (action === 'parent') {
      const { depth } = lines[index]
      if (!depth) return
      let parent = index - 1
      while (parent >= 0 && lines[parent].depth >= depth) parent--
      const line = lines[parent]
      if (line) select({ id: line.id, key: line.key, offset: 0 })
      return
    }
    const { id, key, mirror: ref, projected } = lines[index]
    const node = nodes.get(id)!
    const prev = lines[index - 1]
    const parent = ref ? ref.parent_id : node.parent_id
    const siblings = props.childrenOf(parent)
    const dailyRoot = props.day && lines[index].depth === 0
    const visible = (row: Line) => !props.day || lines.some((l) => l.key === row.key)
    const i = siblings.findIndex((row) => row.key === key)
    const restore = () => select({ id, key, offset })
    const relocate = (parent_id: Parent, before_id: Parent) => {
      if (ref) void mirror(ref.id, { target_node_id: id, parent_id, before_id }).then(restore)
      else move(id, parent_id, before_id, restore)
    }
    function outdent() {
      if (!parent || id === shared || parent === shared || parent === root || searching || dailyRoot)
        return false
      const grand = nodes.get(parent)!.parent_id
      const above = props.childrenOf(grand)
      const pos = above.findIndex((row) => row.key === parent)
      if (pos < 0) return false
      relocate(grand, above[pos + 1]?.key ?? null)
      return true
    }
    if (projected && ['split', 'merge', 'indent', 'outdent', 'up', 'down'].includes(action)) {
      if (action === 'split') zoom(id)
      return
    }
    if (ref && action === 'merge') return
    if (ref && action === 'split') {
      // Enter after a mirror creates a sibling at this location. Don't split
      // the original subtree while editing through another occurrence.
      if (!right)
        void mutate('', { parent_id: parent, before_id: siblings[i + 1]?.key ?? null }, (next) => {
          if (next) select({ id: next })
        })
      else zoom(id)
      return
    }
    switch (action) {
      case 'complete':
        patch(id, { is_completed: !node.is_completed })
        break
      case 'note':
        select(null)
        setNote(key)
        break
      case 'search':
        focusSearch()
        break
      case 'split':
        if (id === shared) {
          add()
          break
        }
        if (expected === '' && !node.note && !node.attachment_count && outdent()) break
        if (
          expected !== undefined && left === expected && right === '' &&
          !shared && !searching && !props.day && !props.inbox &&
          node.meta.kind === 'bullet' && !props.childrenOf(id).length
        ) {
          select({ id: appendInstantly(node, expected), offset: 0 })
          break
        }
        void mutate(
          '/' + id + '/split',
          { left, right, expected, day: dailyRoot ? props.day : undefined },
          (newId) => {
            if (searching) filter('')
            if (newId) select({ id: newId, offset: 0 })
          },
        )
        break
      case 'merge':
        if (shared === id) break
        if (node.attachment_count && expected === '' && !node.note && !props.childrenOf(id).length) {
          select(null)
          removeLine(lines[index])
          break
        }
        if (!prev || prev.mirror || prev.projected || searching) break
        if (props.day && !(prev.key === siblings[i - 1]?.key || prev.id === parent)) break
        void mutate('/' + id + '/merge', { previous_id: prev.id }, () =>
          select({
            id: prev.id,
            offset: useStore.getState().nodes.get(prev.id)!.content.length - (right?.length ?? 0),
          }),
        )
        break
      case 'indent':
        if (id === shared || searching || i <= 0) break
        const into = siblings[i - 1]
        if (!into || into.id === id || !visible(into)) break
        relocate(into.id, null)
        if (into.mirror && !props.expanded.has(into.key)) props.toggleRef(into.key)
        if (ref && !into.mirror && nodes.get(into.id)?.is_collapsed)
          patch(into.id, { is_collapsed: false })
        break
      case 'outdent':
        outdent()
        break
      case 'up':
        if (i > 0 && !searching && visible(siblings[i - 1])) relocate(parent, siblings[i - 1].key)
        break
      case 'down':
        if (i < siblings.length - 1 && !searching && visible(siblings[i + 1]))
          relocate(parent, siblings[i + 2]?.key ?? null)
        break
    }
  }

  function indentWidth(depth: number) {
    return Math.min(depth * 28, Math.max(70, (scroller.current?.clientWidth ?? 800) - 390))
  }

  function destination(event: DragEvent, index: number): Drop | null {
    const source = drag.current
    const target = lines[index]
    if (!source || !editable || searching || target.projected) return null
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientY - rect.top) / rect.height
    const x = event.clientX - rect.left
    const edge = ratio < 0.35 ? 'before' : 'after'
    let anchor = index
    while (edge === 'after' && lines[anchor].depth > 0 && x < indentWidth(lines[anchor].depth) + 29) {
      const depth = lines[anchor].depth
      do {
        anchor--
      } while (lines[anchor].depth >= depth)
    }
    const sibling = lines[anchor]
    const targetIndent = indentWidth(target.depth)
    const inside = anchor === index && edge === 'after' && (
      x >= targetIndent + 85 || (ratio <= 0.65 && x >= targetIndent + 29)
    )
    if (sibling.key === source.key || (!inside && sibling.id === shared)) return null

    const parent_id = inside
      ? target.id
      : sibling.mirror
        ? sibling.mirror.parent_id
        : nodes.get(sibling.id)!.parent_id
    if (ancestors(tree, parent_id).some((ancestor) => ancestor.id === source.id)) return null
    const siblings = props.childrenOf(parent_id)
    const siblingIndex = inside ? -1 : siblings.findIndex((line) => line.key === sibling.key)
    if (!inside && siblingIndex < 0) return null
    const before_id = siblings[siblingIndex + (edge === 'after' ? 1 : 0)]?.key ?? null
    if (before_id === source.key && !duplicate.current && !event.shiftKey) return null

    // A sibling goes after the whole branch. A child goes immediately below its parent.
    let marker = anchor
    if (edge === 'after' && !inside) {
      while (lines[marker + 1]?.depth > sibling.depth) marker++
    }
    return {
      hovered: target.key,
      marker: lines[marker].key,
      edge,
      depth: sibling.depth + Number(inside),
      parent_id,
      before_id,
    }
  }
  function onDrop(event: DragEvent, index: number) {
    const source = drag.current
    if (!source) return
    event.preventDefault()
    const position = destination(event, index)
    drag.current = null
    setDrop(null)
    if (!position) return
    const { parent_id, before_id } = position
    const target = lines[index]
    const expandMirror = () => {
      if (target.mirror && parent_id === target.id && !props.expanded.has(target.key))
        props.toggleRef(target.key)
    }
    const copy = duplicate.current || event.shiftKey
    if (copy || source.mirror) {
      void mirror(copy ? null : source.key, { target_node_id: source.id, parent_id, before_id }).then(() => {
        expandMirror()
        if (!target.mirror && parent_id && nodes.get(parent_id)?.is_collapsed)
          patch(parent_id, { is_collapsed: false })
      })
    } else {
      move(source.id, parent_id, before_id, expandMirror)
    }
  }

  if (
    root &&
    (props.firstChild || (creating === root && !searching && !props.day && editable && nodes.has(root)))
  ) {
    return (
      <FirstChild
        key={root}
        root={root}
        select={select}
        creating={setCreating}
        note={setNote}
        focusSearch={focusSearch}
      />
    )
  }
  if (!lines.length) {
    if (props.day || props.journal)
      return (
        <div className="paper blank-day">
          {editable ? (
            <button onClick={add} aria-label="添加当日笔记">
              <Plus />
              添加当日笔记
            </button>
          ) : (
            <p>这一天暂无安排</p>
          )}
        </div>
      )
    if (props.inbox)
      return (
        <div className="empty flex flex-col items-center">
          <Inbox />
          <h2>收件箱已清空</h2>
          <p>用快速记录收集想法，整理后可移出收件箱。</p>
        </div>
      )
    if (shared && !searching && !childrenByParent.get(root)?.length)
      return (
        <div className="empty">
          <p>此节点下暂无内容</p>
          {editable && (
            <button className="primary mt-4" onClick={add}>
              <Plus />
              新建节点
            </button>
          )}
        </div>
      )
    if (searching || props.childrenOf(root).length)
      return (
        <div className="empty flex flex-col items-center">
          <SearchX size={34} />
          <h2>{searching ? '没有找到匹配的节点' : '已隐藏全部完成项'}</h2>
          {searching ? (
            <button className="secondary mt-4" onClick={() => filter('')}>
              清除搜索
            </button>
          ) : (
            editable && (
              <button className="primary mt-4" onClick={add}>
                <FilePlus2 />
                新建节点
              </button>
            )
          )}
        </div>
      )
    return <Empty add={add} files={props.files} />
  }
  return (
    <div
      className="scroll"
      ref={scroller}
      onPointerDownCapture={startSelectionDrag}
      onPointerMoveCapture={dragSelection}
      onPointerUpCapture={endSelectionDrag}
      onPointerCancelCapture={endSelectionDrag}
      onLostPointerCapture={endSelectionDrag}
      onClickCapture={(event) => {
        if (!ignoreDragClick.current || event.detail === 0) return
        ignoreDragClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }}
      onDragStartCapture={(event) => {
        if (selectionDrag.current) event.preventDefault()
      }}
    >
      <div className="paper">
        <div className="relative" role="tree" aria-label="大纲" style={{ height: list.getTotalSize() }}>
          {list.getVirtualItems().map((virtual) => {
            const line = lines[virtual.index]
            const { id, depth, key, mirror: ref, projected } = line
            const node = nodes.get(id)!
            const hasChildren = props.dailyChildren(id).length > 0
            const collapsed = ref ? !props.expanded.has(key) : node.is_collapsed
            const editing = editable && selected?.id === id && (selected.key ?? selected.id) === key
            const quickActions = swiped === key && !editing
            const movable = editable && !projected && id !== shared
            const canSchedule = movable && !shared && !node.calendar_key
            const path = searching ? ancestors(tree, node.parent_id) : []
            const padding = indentWidth(depth)
            const dragHandle = {
              draggable: movable && !searching,
              onDragStart: (event: DragEvent) => {
                drag.current = line
                duplicate.current = event.shiftKey
                event.dataTransfer.setData('text/plain', id)
                event.dataTransfer.effectAllowed = 'copyMove'
              },
              onDragEnd: () => {
                drag.current = null
                setDrop(null)
              },
            }
            return (
              <div
                key={key}
                data-mirror={ref?.id}
                aria-description={node.last_comment && pane.unread(id) ? '有未读评论' : undefined}
                data-menu-open={activeKey === key || undefined}
                data-kind={node.meta.kind}
                data-highlight={props.highlight === key || undefined}
                onTouchStart={(e) => {
                  clearCompletionPreview(e.currentTarget)
                  const t = e.touches[0]
                  touch.current =
                    e.touches.length === 1 &&
                    !(e.target as Element).closest('.editor,textarea,input,button')
                      ? { x: t.clientX, y: t.clientY, key, identifier: t.identifier }
                      : null
                }}
                onTouchMove={(e) => {
                  const start = touch.current
                  if (!editable || !start || start.key !== key) return
                  const row = e.currentTarget
                  const point = e.touches[0]
                  if (e.touches.length !== 1 || point.identifier !== start.identifier) {
                    touch.current = null
                    clearCompletionPreview(row)
                    return
                  }
                  const distance = point.clientX - start.x
                  if (distance < 12 || Math.abs(point.clientY - start.y) > distance * 0.45) {
                    clearCompletionPreview(row)
                    return
                  }
                  row.style.setProperty(
                    '--completion-swipe',
                    Math.min(distance, row.clientWidth * 0.46) + 'px',
                  )
                  row.setAttribute('data-completion-preview', '')
                  row.toggleAttribute('data-completion-ready', distance >= swipeDistance)
                }}
                onTouchEnd={(e) => {
                  const start = touch.current
                  touch.current = null
                  clearCompletionPreview(e.currentTarget)
                  if (!start || start.key !== key || !e.changedTouches.length) return
                  const t = e.changedTouches[0]
                  if (t.identifier !== start.identifier) return
                  const dx = t.clientX - start.x
                  if (
                    Math.abs(dx) < swipeDistance ||
                    Math.abs(t.clientY - start.y) > Math.abs(dx) * 0.45
                  )
                    return
                  if (dx < 0) setSwiped(key)
                  else if (editable) {
                    setSwiped(undefined)
                    patch(id, { is_completed: !node.is_completed })
                  }
                }}
                onTouchCancel={(e) => {
                  touch.current = null
                  clearCompletionPreview(e.currentTarget)
                }}
                onContextMenu={(e) => {
                  if (
                    (e.target as Element).closest('.editor,textarea') ||
                    window.getSelection()?.toString()
                  )
                    return
                  e.preventDefault()
                  show({ line, note: () => setNote(key), x: e.clientX, y: e.clientY })
                }}
                ref={list.measureElement}
                data-index={virtual.index}
                data-id={id}
                role="treeitem"
                aria-level={depth + 1}
                aria-selected={chosen.size && !ref && !projected ? chosen.has(id) : undefined}
                aria-expanded={hasChildren ? !collapsed : undefined}
                className={
                  'row ' +
                  (ref ? 'mirror-row ' : '') +
                  (node.is_completed ? 'done ' : '') +
                  (editing ? 'editing' : '')
                }
                style={
                  {
                    transform: 'translateY(' + virtual.start + 'px)',
                    paddingLeft: padding,
                    '--indent': padding + 'px',
                  } as CSSProperties
                }
                onDragOver={(e) => {
                  if (!drag.current) return
                  const position = destination(e, virtual.index)
                  setDrop(position)
                  if (!position) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = e.shiftKey || duplicate.current ? 'copy' : 'move'
                }}
                onDragLeave={(e) => {
                  if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
                    setDrop((current) => (current?.hovered === key ? null : current))
                }}
                onDrop={(e) => onDrop(e, virtual.index)}
                {...(editable && !projected && !ref && attachmentDropTarget(id))}
              >
                <div className="guides" style={{ width: padding }} />
                {drop?.marker === key && (
                  <div
                    className="outline-drop-line"
                    aria-hidden="true"
                    data-edge={drop.edge}
                    style={{ left: indentWidth(drop.depth) + 47 }}
                  />
                )}
                {editable && (
                  <span className="swipe-complete" aria-hidden="true">
                    {node.is_completed ? <Undo2 /> : <Check />}
                  </span>
                )}
                <More line={line} note={() => setNote(key)} {...dragHandle} />
                <button
                  className="fold"
                  disabled={searching || !hasChildren}
                  aria-label={collapsed ? '展开' : '折叠'}
                  onClick={() =>
                    ref
                      ? props.toggleRef(key)
                      : editable
                        ? patch(id, { is_collapsed: !node.is_collapsed })
                        : localFold(node)
                  }
                >
                  {hasChildren && !searching && (
                    <ChevronRight className={collapsed ? '' : 'rotate-90'} />
                  )}
                </button>
                <button
                  className={'bullet ' + (hasChildren && collapsed ? 'closed' : '')}
                  aria-label="进入节点"
                  title={marked.has(id) ? '聚焦此节点 · 镜像' : '聚焦此节点'}
                  onClick={(e) => (e.altKey ? pane.open(pane.count, id) : zoom(id))}
                  {...dragHandle}
                >
                  {marked.has(id) ? (
                    <span className="mirror-mark" aria-hidden="true" />
                  ) : node.meta.kind === 'number' ? (
                    <b>{sequence.get(key)}.</b>
                  ) : (
                    <span />
                  )}
                </button>
                {node.meta.kind === 'ai' && (
                  <button className="ai-node" aria-label="打开 AI 节点" onClick={() => pane.ai(id)}>
                    <Sparkles />
                  </button>
                )}
                {node.calendar_key === 'calendar' && (
                  <CalendarDays className="calendar-symbol" aria-hidden="true" />
                )}
                {node.meta.kind === 'todo' && <Todo node={node} />}
                <div className="body min-w-0 flex-1">
                  {path.length > 0 && (
                    <button className="path" onClick={() => zoom(node.parent_id)}>
                      <CornerDownRight />
                      {path.map((p) => p.content || '未命名').join(' / ')}
                    </button>
                  )}
                  {editing ? (
                    <Editor
                      line={line}
                      note={() => setNote(key)}
                      node={node}
                      selection={selected}
                      navigateRows
                      day={depth === 0 ? props.day : undefined}
                      pasted={!searching && id !== shared ? (next) => select({ id: next }) : undefined}
                      command={(...args) => command(virtual.index, ...args)}
                      filter={filter}
                      blur={() =>
                        select((current) => ((current?.key ?? current?.id) === key ? null : current))
                      }
                    />
                  ) : (
                    <div
                      className={editable ? 'preview' : 'preview readonly'}
                      onClick={(e) => {
                        if (!editable) return
                        if (
                          !ref &&
                          !projected &&
                          id !== shared &&
                          (chosen.size || e.metaKey || e.ctrlKey || e.shiftKey)
                        ) {
                          choose(id, e.shiftKey)
                          return
                        }
                        if (scroller.current && outlineSelection(scroller.current)) return
                        select({ id, key, ...previewSelection(e) })
                      }}
                    >
                      {node.content || useStore.getState().outgoing.has(id) ? (
                        <LinkedText
                          node={node}
                          render={(text, at) => (
                            <Preview node={node} value={text} start={at} filter={filter} />
                          )}
                        />
                      ) : node.meta.kind === 'divider' ? null : (
                        <span className="placeholder">空白节点</span>
                      )}
                    </div>
                  )}
                  <Badges node={node} />
                  {note === key ? (
                    <Note node={node} close={() => setNote(null)} />
                  ) : (
                    node.note && (
                      <NotePreview className="note" node={node} filter={filter}
                        edit={editable ? () => setNote(key) : undefined} />
                    )
                  )}
                  <YouTubePreviews node={node} />
                  {node.attachment_count > 0 && <ImageAttachments node={node} editable={editable} />}
                </div>
                {quickActions && (
                  <div
                    className="swipe-actions"
                    role="group"
                    aria-label="笔记快捷操作"
                    onPointerDown={(e) => {
                      handledTouchClick.current = null
                      const button = (e.target as Element).closest('button')
                      if (e.pointerType === 'touch' && e.isPrimary && button)
                        quickTap.current = { id: e.pointerId, x: e.clientX, y: e.clientY, button }
                    }}
                    onPointerCancel={() => {
                      quickTap.current = null
                    }}
                    onPointerUp={(e) => {
                      const tap = quickTap.current
                      quickTap.current = null
                      if (
                        tap?.id !== e.pointerId ||
                        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10
                      )
                        return
                      const bounds = tap.button.getBoundingClientRect()
                      if (
                        e.clientX >= bounds.left &&
                        e.clientX <= bounds.right &&
                        e.clientY >= bounds.top &&
                        e.clientY <= bounds.bottom
                      ) {
                        // Handle touch release before the browser can suppress the
                        // synthesized click after the horizontal gesture.
                        e.preventDefault()
                        handledTouchClick.current = tap.button
                        tap.button.click()
                      }
                    }}
                    onClickCapture={(e) => {
                      if (
                        handledTouchClick.current &&
                        e.nativeEvent.isTrusted &&
                        e.detail > 0 &&
                        (e.target as Element).closest('button') === handledTouchClick.current
                      ) {
                        e.preventDefault()
                        e.stopPropagation()
                      }
                    }}
                  >
                    {canSchedule && (
                      <>
                        <button
                          aria-label="移到明天"
                          title="移到明天"
                          onClick={() => {
                            setSwiped(undefined)
                            moveDay(line, dayKey(1), '已移到明天')
                          }}
                        >
                          <CalendarPlus />
                        </button>
                        <button
                          aria-label="移到下周"
                          title="移到下周"
                          onClick={() => {
                            setSwiped(undefined)
                            moveDay(line, nextWeekKey(), '已移到下周')
                          }}
                        >
                          <CalendarClock />
                        </button>
                      </>
                    )}
                    {movable && (ref || !node.calendar_key) && (
                      <button
                        aria-label={ref ? '移除镜像' : '删除节点'}
                        title={ref ? '移除镜像' : '删除节点'}
                        onClick={() => {
                          setSwiped(undefined)
                          removeLine(line)
                        }}
                      >
                        <Trash2 />
                      </button>
                    )}
                    {movable && !ref && (
                      <button
                        aria-label="复制笔记"
                        title="复制笔记"
                        onClick={() => {
                          void copyBranch(line)
                        }}
                      >
                        <Copy />
                      </button>
                    )}
                    <button
                      aria-label="更多操作"
                      title="更多操作"
                      onClick={(e) => {
                        const box = e.currentTarget.getBoundingClientRect()
                        setSwiped(undefined)
                        show({
                          line,
                          note: () => setNote(key),
                          x: box.left,
                          y: box.bottom,
                          grouped: true,
                        })
                      }}
                    >
                      <Ellipsis />
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          {editable && !searching && (
            <button
              className="append"
              aria-label={props.day || props.journal ? '添加当日笔记' : '添加节点'}
              style={{ top: list.getTotalSize() - 44 }}
              onClick={add}
            >
              <Plus />
              <span>添加节点</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
