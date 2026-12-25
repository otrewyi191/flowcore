import { useEffect, useRef, useState } from 'react'
import { editorTarget, type Selection } from './Editor'
import { useNavigation } from './Navigation'
import { useCommands, removeLine } from './Commands'
import { usePane } from './Panes'
import { bindings, hint, keyOf, shortcut, type Shortcut } from './shortcuts'
import { outlineSelection } from './outlineClipboard'
import {
  ancestors,
  bulk,
  copyBranch,
  localFold,
  metadata,
  mutate,
  patch,
  saved,
  star,
  travel,
  useStore,
  type BlockKind,
  type Parent,
  type Line,
} from './store'

const kinds: Partial<Record<Shortcut, BlockKind>> = {
  heading: 'heading',
  heading2: 'heading2',
  heading3: 'heading3',
  paragraph: 'paragraph',
  codeBlock: 'code',
  quote: 'quote',
  bullet: 'bullet',
  todo: 'todo',
  number: 'number',
}
interface Props {
  select: (next: Selection | null) => void
  today: () => void
  escape: () => void
  toggleCompleted: () => void
  reveal: (parent: Parent, key: string) => void
  exportPage: (id: Parent) => void
  toggleRef: (key: string) => void
  expanded: Set<string>
  childrenOf: (id: Parent) => Line[]
}
const globalCommands: Shortcut[] = [
  'today',
  'jump',
  'home',
  'completed',
  'star',
  'left',
  'help',
  'newPane',
  'closePane',
  'nextUnread',
  'previousUnread',
  'chat',
  'ai',
  'export',
  'present',
  'print',
  'sync',
]
function Launcher({ run, close }: { run: (key: Shortcut) => void; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [term, filter] = useState('')
  const [index, select] = useState(0)
  const list = globalCommands.filter((k) =>
    (k + bindings[k].join(' ')).toLowerCase().includes(term.trim().toLowerCase()),
  )
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  function execute(key: Shortcut) {
    ref.current?.close()
    close()
    run(key)
  }
  return (
    <dialog className="launcher" ref={ref} aria-label="命令面板" onCancel={close}>
      <input
        aria-label="搜索命令"
        placeholder="搜索命令"
        autoFocus
        value={term}
        onChange={(e) => {
          filter(e.target.value)
          select(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || !list.length) return
          if (e.key === 'Enter') {
            e.preventDefault()
            execute(list[index])
          }
          if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault()
            const next = (index + list.length + (e.key === 'ArrowDown' ? 1 : -1)) % list.length
            select(next)
            ref.current?.querySelectorAll('button')[next]?.scrollIntoView({ block: 'nearest' })
          }
        }}
      />
      <div className="choices" role="listbox">
        {list.map((key, i) => (
          <button key={key} aria-selected={i === index} role="option" onClick={() => execute(key)}>
            {bindings[key][0]}
            <kbd className="ml-auto">{hint(key)}</kbd>
          </button>
        ))}
      </div>
    </dialog>
  )
}

export function KeyboardActions(props: Props) {
  const pane = usePane()
  const nav = useNavigation()
  const commands = useCommands()
  const { lines, root, zoom, query, access, chosen, clearSelection } = nav
  const { editable, root_node_id: shared } = access
  const [launcher, launch] = useState(false)
  const tree = useStore()
  const { nodes } = tree
  function siblings(line: Line) {
    const parent = line.mirror ? line.mirror.parent_id : nodes.get(line.id)!.parent_id
    return props.childrenOf(parent).filter((c) => !nav.hide || !nodes.get(c.id)?.is_completed)
  }
  function sibling(line: Line, delta: number) {
    const group = siblings(line)
    const pos = group.findIndex((c) => c.key === (line.mirror?.id ?? line.id))
    return pos < 0 ? undefined : group[pos + delta]
  }
  function focus(line: Line) {
    const location = lines.find((l) => l.key === line.key)
    if (location && editable) props.select({ id: line.id, key: line.key })
    else props.reveal(line.mirror ? line.mirror.parent_id : nodes.get(line.id)!.parent_id, line.key)
  }
  function unread(start: Parent, delta: number) {
    const stack = [...(tree.childrenByParent.get(null) ?? [])].reverse()
    const order: string[] = []
    while (stack.length) {
      const id = stack.pop()!
      order.push(id)
      const kids = tree.childrenByParent.get(id) ?? []
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
    }
    const pos = start ? order.indexOf(start) : delta === 1 ? -1 : 0
    for (let i = 1; i <= order.length; i++) {
      const id = order[(pos + delta * i + order.length) % order.length]
      if (!pane.unread(id)) continue
      if (!editable || !lines.some((l) => l.key === id)) props.reveal(nodes.get(id)!.parent_id, id)
      if (editable) props.select({ id })
      return
    }
    commands.message('没有未读评论')
  }
  function run(key: Shortcut, event?: KeyboardEvent) {
    const target = event?.target instanceof HTMLElement ? event.target : null
    const editor = target?.closest<HTMLElement>('.tiptap')
    const editing = editor && editorTarget(editor)
    const row = target?.closest<HTMLElement>('[data-index][data-id]')
    const active = editing?.line ?? (row ? lines[Number(row.dataset.index)] : undefined)
    const selected = chosen.size
      ? lines.filter((l) => chosen.has(l.id) && !l.projected && !l.mirror)
      : []
    const current = active ?? selected[0]
    const id = current?.id ?? root
    const line = current ?? (id ? { id, key: id, depth: 0, projected: false } : undefined)
    const node = id ? nodes.get(id) : undefined
    const rect = (editor ?? row ?? pane.element.current?.querySelector('h1'))?.getBoundingClientRect()
    const selection = selected.filter(
      (c) => !ancestors(tree, nodes.get(c.id)!.parent_id).some((p) => chosen.has(p.id)),
    )
    const show = (initial: 'move' | 'commands') => {
      if (!line) return
      commands.show({
        line,
        initial,
        note:
          editing?.note ??
          (() => {
            if (editable) props.select({ id: line.id })
          }),
        x: rect?.left ?? 32,
        y: rect?.bottom ?? 80,
      })
    }
    switch (key) {
      case 'help':
        pane.toggle('help')
        return
      case 'left':
        pane.setSidebar(!pane.sidebar)
        return
      case 'sync':
        void saved().then(() => {
          if (!useStore.getState().error) commands.message('更改已保存')
        })
        return
      case 'today':
        props.today()
        return
      case 'home':
        zoom(null)
        return
      case 'jump':
        nav.open()
        return
      case 'search':
        if (pane.tools) pane.toggle(null)
        else if (chosen.size) clearSelection()
        else props.escape()
        return
      case 'completed':
        props.toggleCompleted()
        return
      case 'star': {
        const value = query && root ? 'in:' + root + ' ' + query : query || root
        if (!shared && value) star(query ? 'search' : 'node', value)
        else commands.message('请先进入笔记或搜索结果页')
        return
      }
      case 'zoomIn':
        if (current) zoom(current.id)
        return
      case 'zoomOut':
        if (query) {
          zoom(root)
          return
        }
        if (root) {
          const parent = nodes.get(root)?.parent_id ?? null
          zoom(parent)
          if (editable && root !== shared) props.select({ id: root })
        }
        return
      case 'prevSibling':
      case 'nextSibling': {
        if (current) {
          const next = sibling(current, key === 'nextSibling' ? 1 : -1)
          if (next) focus(next)
        }
        return
      }
      case 'previousPage':
      case 'nextPage': {
        const page = root ? { id: root, key: root, depth: 0, projected: false } : current
        const next = page && sibling(page, key === 'nextPage' ? 1 : -1)
        if (next) zoom(next.id)
        return
      }
      case 'collapse':
      case 'expand':
      case 'toggle': {
        if (!current || !node) return
        const collapsed = current.mirror ? !props.expanded.has(current.key) : node.is_collapsed
        const next = key === 'toggle' ? !collapsed : key === 'collapse'
        if (props.childrenOf(current.id).length && next !== collapsed) {
          if (current.mirror) props.toggleRef(current.key)
          else if (editable) patch(current.id, { is_collapsed: next })
          else localFold(node)
        } else if (
          next &&
          node.parent_id &&
          node.parent_id !== root &&
          !current.projected &&
          !current.mirror
        ) {
          const parent = nodes.get(node.parent_id)!
          if (!parent.is_collapsed) {
            if (editable) patch(parent.id, { is_collapsed: true })
            else localFold(parent)
          }
          focus({ id: parent.id, key: parent.id, depth: 0, projected: false })
        }
        return
      }
      case 'pane':
      case 'sendPane':
        if (event) pane.open(Number(keyOf(event)) - 1, key === 'sendPane' ? id : undefined)
        return
      case 'newPane':
        pane.open(pane.count, root)
        return
      case 'closePane':
        pane.close()
        return
      case 'chat':
        if (pane.tools === 'chat') pane.toggle(null)
        else pane.ai(root)
        return
      case 'present':
        pane.present(id)
        return
      case 'print':
        pane.present(root, true)
        return
      case 'read':
        if (id) {
          pane.read(id)
          commands.message('已标记为已读')
        }
        return
      case 'previousUnread':
      case 'nextUnread':
        unread(id, key === 'nextUnread' ? 1 : -1)
        return
      case 'comment':
        if (id) pane.comment(id)
        return
      case 'copyLink':
        if (id) commands.permalink(id)
        return
      case 'shareLink':
        if (editable && !shared && id) commands.shareLink(id)
        else if (!shared) commands.message('请先选中或进入要分享的笔记')
        return
      case 'palette':
        if (line) show('commands')
        else launch(true)
        return
      case 'export':
        props.exportPage(id ?? shared ?? null)
        return
      case 'undo':
      case 'redo':
        if (editable) travel(key === 'redo')
        return
    }
    if (!editable) return
    if (key === 'ai') {
      const parent_id = id ?? shared ?? null
      void mutate(
        '/import',
        { parent_id, rows: [{ depth: 0, content: 'AI', meta: { kind: 'ai' } }] },
        (created) => {
          if (!created) return
          props.reveal(parent_id, created)
          pane.ai(created)
        },
      )
      return
    }
    if (!line || !node || !id) return
    const kind = kinds[key]
    if (kind) {
      if (selected.length > 1) {
        void bulk(
          selected.map(({ id }) => {
            const meta = nodes.get(id)!.meta
            return {
              kind: 'set',
              id,
              fields: { meta: { ...meta, kind, repeat: kind === 'todo' ? meta.repeat : '' } },
              expected: { meta },
            }
          }),
        )
      } else metadata(id, { kind })
      return
    }
    if (key === 'complete' && selected.length) {
      const done = !selected.every((l) => nodes.get(l.id)?.is_completed)
      void bulk(
        selected.map(({ id }) => ({ kind: 'set', id, fields: { is_completed: done } })),
        clearSelection,
      )
      return
    }
    if (line.projected) return
    if (key === 'mirror') {
      commands.copy(
        id,
        selection.map((l) => l.id),
      )
      return
    }
    if (id === shared) return
    switch (key) {
      case 'move':
        show('move')
        break
      case 'duplicate':
        if (selection.length > 1)
          void bulk(
            selection.map((c) => ({ kind: 'copy', id: c.id })),
            clearSelection,
          )
        else
          void copyBranch({ ...line, mirror: undefined }, (item) => {
            props.reveal(item.parent_id, item.id)
            props.select({ id: item.id })
          })
        break
      case 'remove':
        if (selection.length)
          void bulk(
            selection.map((c) => ({ kind: 'delete', id: c.id })),
            clearSelection,
          )
        else removeLine(line)
        break
    }
  }
  useEffect(() => {
    if (!pane.active) return
    function deleteSelection(e: KeyboardEvent, target: HTMLElement | null) {
      if (
        !editable ||
        !tree.ready ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.key !== 'Backspace' ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        target?.closest('input,textarea,select,[contenteditable],[data-image-keyboard]')
      ) return false

      const native = window.getSelection()
      let ids = chosen
      if (native?.rangeCount && !native.isCollapsed) {
        const container = pane.element.current
        const range = container && outlineSelection(container)
        if (!range) return false
        ids = new Set<string>()
        for (const row of range.cloneContents().querySelectorAll<HTMLElement>('.row[data-index][data-id]')) {
          const line = lines[Number(row.dataset.index)]
          const text = row.querySelector(':scope > .body > :is(.preview,.note)')
          if (line && line.id === row.dataset.id && !line.mirror && !line.projected && text?.textContent?.trim())
            ids.add(line.id)
        }
        if (ids.size < 2) return false
      }
      if (!ids.size) return false
      const roots = lines.filter(
        (line) =>
          ids.has(line.id) && line.id !== shared && !line.mirror && !line.projected &&
          !ancestors(tree, nodes.get(line.id)!.parent_id).some((parent) => ids.has(parent.id)),
      )
      if (!roots.length) return false
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) {
        native?.removeAllRanges()
        void bulk(roots.map((line) => ({ kind: 'delete', id: line.id })), clearSelection)
      }
      return true
    }
    function handle(e: KeyboardEvent) {
      if (document.querySelector('dialog[open], :is(.image-options-popover:popover-open)')) return
      const target = e.target instanceof HTMLElement ? e.target : null
      if (deleteSelection(e, target)) return
      const key = shortcut(e)
      if (!key) return
      // Visibility belongs to the pane and is usable before its first snapshot arrives.
      if (!tree.ready && key !== 'completed') return
      if (
        target?.closest('input,textarea,select') &&
        ![
          'help',
          'sync',
          'today',
          'jump',
          'home',
          'completed',
          'left',
          'chat',
          'search',
          'newPane',
          'closePane',
          'pane',
        ].includes(key)
      )
        return
      if (
        key === 'search' &&
        (document.querySelector('.filter-sheet') || target?.closest('.suggest-tags'))
      )
        return
      const editor = target?.closest<HTMLElement>('.tiptap')
      if (editor && editorTarget(editor)?.composing()) return
      // A provisional child has no ID. Never apply row commands to its parent.
      if (
        editor?.closest('.first-child') &&
        !globalCommands.includes(key) &&
        !['zoomOut', 'previousPage', 'nextPage', 'capture', 'pane', 'sendPane', 'search'].includes(key)
      )
        return
      // Editors can resolve a caret inside a link even without a selection.
      if (
        key === 'jump' &&
        keyOf(e) === 'K' &&
        (editor || target?.matches('textarea[data-note-editor]'))
      )
        return
      if (
        [
          'split',
          'merge',
          'note',
          'capture',
          'moveUp',
          'moveDown',
          'indent',
          'outdent',
          'bold',
          'italic',
          'underline',
          'strike',
          'code',
          'highlight',
        ].includes(key)
      )
        return
      if (key === 'complete' && !chosen.size) return
      if ((key === 'undo' || key === 'redo') && editor) return
      if (key === 'search' && editor && !pane.tools && !chosen.size) return
      if (key === 'search' && target?.closest('textarea') && !pane.tools) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat || ['prevSibling', 'nextSibling'].includes(key)) run(key, e)
    }
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  })
  return launcher ? <Launcher close={() => launch(false)} run={run} /> : null
}
