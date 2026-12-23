import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CalendarDays,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Clock3,
  Copy,
  Files,
  Move,
  Redo2,
  Search,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  ancestors,
  bulk,
  dayKey,
  star,
  travel,
  useStore,
  type Bookmark,
  type Line,
  type Parent,
} from './store'
import type { CalendarPage } from './Calendar'
import type { Access } from './Access'
import './navigation.css'

interface Props {
  access: Access
  root: Parent
  query: string
  lines: Line[]
  hide: boolean
  children: ReactNode
  calendar?: CalendarPage
  zoom: (id: Parent, calendar?: CalendarPage) => void
  search: (text: string, scope?: Parent) => void
}
type Nav = Omit<Props, 'children'> & {
  open: () => void
  recent: string[]
  chosen: Set<string>
  choose: (id: string, range?: boolean) => void
}
const context = createContext<Nav | null>(null)
export const useNavigation = () => useContext(context)!
function readRecent(key: string): string[] {
  try {
    const a = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(a) ? a.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}
export function Navigation({ children, ...props }: Props) {
  const { access, root, query, lines, zoom, search } = props
  const { nodes, ready } = useStore()
  const [jump, setJump] = useState(false)
  const [chosen, select] = useState(new Set<string>())
  const last = useRef('')
  const key = 'flowcore.recent.' + access.user?.id
  const [recent, save] = useState<string[]>(() => (access.root_node_id ? [] : readRecent(key)))
  useEffect(() => {
    select(new Set())
    if (!ready || !root) return
    save((ids) => {
      const next = [root, ...ids.filter((x) => x !== root)].slice(0, 20)
      if (!access.root_node_id) localStorage.setItem(key, JSON.stringify(next))
      return next
    })
  }, [root, ready, key, access.root_node_id])
  useEffect(() => {
    select(new Set())
  }, [query, props.calendar?.day, props.calendar?.mode])
  function choose(id: string, range = false) {
    const next = new Set(chosen)
    const real = lines.filter((r) => !r.mirror && !r.projected && r.id !== access.root_node_id)
    const start = real.findIndex((x) => x.id === last.current)
    const end = real.findIndex((x) => x.id === id)
    if (range && start >= 0 && end >= 0) {
      for (const row of real.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(row.id)
    } else if (!next.delete(id)) next.add(id)
    last.current = id
    select(next)
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return
      if (e.key === 'Escape' && chosen.size) {
        e.preventDefault()
        select(new Set())
        return
      }
      if (!e.ctrlKey && !e.metaKey) return
      const k = e.key.toLowerCase()
      if (k === 'k') {
        e.preventDefault()
        setJump(true)
        return
      }
      if (!access.editable || (e.target as Element)?.closest('input,textarea,.tiptap')) return
      if (k === 'z' || k === 'y') {
        e.preventDefault()
        travel(k === 'y' || e.shiftKey)
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [chosen, access.editable])
  const ids = [...chosen].filter(
    (id) =>
      nodes.has(id) &&
      !ancestors(
        { nodes, childrenByParent: useStore.getState().childrenByParent },
        nodes.get(id)!.parent_id,
      ).some((n) => chosen.has(n.id)),
  )
  return (
    <context.Provider value={{ ...props, open: () => setJump(true), recent, chosen, choose }}>
      {children}
      {jump && (
        <Finder
          title="快速跳转"
          close={() => setJump(false)}
          pick={(id) => {
            setJump(false)
            zoom(id)
          }}
          search={(q) => {
            setJump(false)
            search(q)
          }}
        />
      )}
      {!!ids.length && <SelectionBar ids={ids} clear={() => select(new Set())} />}
    </context.Provider>
  )
}

function Finder({
  title,
  close,
  pick,
  search,
  blocked,
}: {
  title: string
  close: () => void
  pick: (p: Parent) => void
  search?: (q: string) => void
  blocked?: Set<string>
}) {
  const tree = useStore()
  const { recent, access } = useNavigation()
  const ref = useRef<HTMLDialogElement>(null)
  const [term, setTerm] = useState('')
  const [index, set] = useState(0)
  const q = term.trim().toLowerCase()
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const choices: { key: string; label: string; hint: string; run: () => void }[] = []
  if (!q && !access.root_node_id)
    choices.push({ key: 'home', label: '全部笔记', hint: '顶层', run: () => pick(null) })
  const visited = new Set<string>()
  function include(id: string, heading: string) {
    const n = tree.nodes.get(id)
    if (
      !n ||
      blocked?.has(id) ||
      visited.has(id) ||
      (q && !(n.content + ' ' + n.note).toLowerCase().includes(q))
    )
      return
    visited.add(id)
    const path = ancestors(tree, n.parent_id)
      .map((p) => p.content || '未命名')
      .join(' › ')
    choices.push({
      key: id,
      label: n.content || '未命名节点',
      hint: [heading, path].filter(Boolean).join(' · '),
      run: () => pick(id),
    })
  }
  if (!q && search) {
    for (const id of recent) include(id, '最近访问')
    for (const b of tree.bookmarks) if (b.kind === 'node') include(b.value, '收藏')
  }
  for (const id of tree.nodes.keys()) {
    include(id, '')
    if (choices.length >= 100) break
  }
  if (q && search)
    choices.push({
      key: 'search',
      label: '搜索全文 “' + term.trim() + '”',
      hint: '',
      run: () => search(term.trim()),
    })
  const active = Math.min(index, choices.length - 1)
  useEffect(() => {
    ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <dialog ref={ref} aria-label={title} className="finder" onCancel={close}>
      <div className="palette-bar">
        <Search />
        <input
          placeholder={title}
          aria-label={title}
          autoFocus
          value={term}
          onChange={(e) => {
            setTerm(e.target.value)
            set(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              choices[active]?.run()
            }
            if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && choices.length) {
              e.preventDefault()
              set((active + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)
            }
          }}
        />
        <button aria-label="关闭查找" onClick={close}>
          <X />
        </button>
      </div>
      <div className="choices locations" role="listbox">
        {choices.map((item, i) => (
          <button role="option" key={item.key} aria-selected={active === i} onClick={item.run}>
            <ArrowRight />
            <span className="option-text">
              <span>{item.label}</span>
              {item.hint && <small>{item.hint}</small>}
            </span>
          </button>
        ))}
        {!choices.length && <div className="command-empty">没有可用位置</div>}
      </div>
    </dialog>
  )
}
export function Quick() {
  const { open } = useNavigation()
  return (
    <button className="quick" onClick={open}>
      <Search />
      快速跳转<kbd>Ctrl K</kbd>
    </button>
  )
}

export function NavArrows() {
  const { root, zoom, search, query, calendar } = useNavigation()
  const [path, setPath] = useState<{
    items: { id: Parent; q: string; calendar?: CalendarPage }[]
    i: number
  }>({
    items: [{ id: null, q: '' }],
    i: 0,
  })
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setPath((p) => {
          const here = p.items[p.i]
          if (
            here.id === root &&
            here.q === query &&
            here.calendar?.day === calendar?.day &&
            here.calendar?.mode === calendar?.mode &&
            here.calendar?.today === calendar?.today
          )
            return p
          const list = p.items.slice(0, p.i + 1)
          if (here.q && query) list.pop()
          list.push({ id: root, q: query, calendar })
          const items = list.slice(-100)
          return { items, i: items.length - 1 }
        }),
      query ? 250 : 0,
    )
    return () => clearTimeout(timer)
  }, [root, query, calendar])
  function go(i: number) {
    const next = path.items[i]
    setPath({ ...path, i })
    zoom(next.id, next.calendar)
    if (next.q) search(next.q, next.id)
  }
  return (
    <div className="travel">
      <button aria-label="后退" disabled={!path.i} onClick={() => go(path.i - 1)}>
        <ArrowLeft />
      </button>
      <button
        aria-label="前进"
        disabled={path.i === path.items.length - 1}
        onClick={() => go(path.i + 1)}
      >
        <ArrowRight />
      </button>
    </div>
  )
}
export function StarButton() {
  const { root, query, access } = useNavigation()
  const saved = useStore((s) => s.bookmarks)
  const kind = query ? 'search' : 'node'
  const value = query && root ? 'in:' + root + ' ' + query : query || root
  if (!value || access.root_node_id) return null
  const active = saved.some((b) => b.kind === kind && b.value === value)
  const label = (active ? '取消收藏' : '收藏') + (query ? '搜索条件' : '节点')
  return (
    <button
      className={'icon star ' + (active ? 'starred' : '')}
      aria-label={label}
      title={label}
      onClick={() => star(kind, value)}
    >
      <Star />
    </button>
  )
}
export function Library() {
  const { access, root, recent, hide, zoom, search, calendar, query } = useNavigation()
  const { nodes, bookmarks, childrenByParent } = useStore()
  const [expanded, toggle] = useState(new Set<string>())
  const [limit, more] = useState(30)
  const outline = useRef<HTMLDetailsElement>(null)
  const calendarRoot = (childrenByParent.get(null) ?? []).find(
    (id) => nodes.get(id)?.calendar_key === 'calendar',
  )
  const goToday = () => zoom(null, { mode: 'day', day: dayKey(), today: true })
  const focusPath = ancestors({ nodes, childrenByParent }, root)
  const activeBranch =
    focusPath[0]?.id === calendarRoot && calendarRoot
      ? focusPath
          .slice(0, -1)
          .map((n) => n.id)
          .join('/')
      : ''
  useEffect(() => {
    if (!activeBranch) return
    toggle((prev) => new Set([...prev, ...activeBranch.split('/')]))
    if (outline.current) outline.current.open = true
  }, [activeBranch, root, calendar])
  const [calendarLimit, showMoreDays] = useState(40)
  const rows = useMemo(() => {
    function collect(ids: string[], max: number, follow?: string) {
      const list: { id: string; depth: number }[] = []
      const stack = ids.map((id) => ({ id, depth: 0 })).reverse()
      let pending = follow
      while (stack.length && (list.length <= max || pending)) {
        const row = stack.pop()!
        if (hide && nodes.get(row.id)?.is_completed && !nodes.get(row.id)?.calendar_key) continue
        list.push(row)
        if (row.id === pending) pending = undefined
        if (expanded.has(row.id)) {
          const kids = childrenByParent.get(row.id) ?? []
          for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i], depth: row.depth + 1 })
        }
      }
      return list
    }
    const normal = collect(
      (childrenByParent.get(access.root_node_id ?? null) ?? []).filter((id) => id !== calendarRoot),
      limit,
    )
    const follow =
      activeBranch && root && activeBranch.split('/').every((id) => expanded.has(id)) ? root : undefined
    const journal = collect(calendarRoot ? [calendarRoot] : [], calendarLimit, follow)
    return { normal, journal }
  }, [
    nodes,
    childrenByParent,
    access.root_node_id,
    hide,
    expanded,
    limit,
    calendarLimit,
    calendarRoot,
    activeBranch,
    root,
  ])
  const focused = rows.journal.findIndex((row) => row.id === root)
  useEffect(() => {
    if (focused < 0) return
    if (focused >= calendarLimit) showMoreDays(focused + 10)
    else outline.current?.querySelector('.library-row.active')?.scrollIntoView({ block: 'nearest' })
  }, [focused, calendarLimit, root])
  function entry(b: Bookmark, pinned: boolean) {
    const scope = b.kind === 'search' ? /^in:([0-9a-f-]{36}) ([\s\S]+)$/.exec(b.value) : null
    if (scope && !nodes.has(scope[1])) return null
    const label = scope
      ? (nodes.get(scope[1])?.content || '未命名') + ' · ' + scope[2]
      : b.kind === 'node'
        ? (nodes.get(b.value)?.content ?? '未命名')
        : b.value
    if (b.kind === 'node' && !nodes.has(b.value)) return null
    return (
      <div key={b.kind + b.value} className="library-row">
        <button
          onClick={() =>
            b.kind === 'node' ? zoom(b.value) : scope ? search(scope[2], scope[1]) : search(b.value)
          }
        >
          {b.kind === 'search' ? <Search /> : pinned ? <Star /> : <Clock3 />}
          <span className="truncate">{label || '未命名节点'}</span>
        </button>
        {pinned && (
          <button aria-label={'取消收藏 ' + label} onClick={() => star(b.kind, b.value)}>
            <X />
          </button>
        )}
      </div>
    )
  }
  return (
    <>
      <details open ref={outline} className="outline-directory">
        <summary>
          <ChevronRight />
          <button
            className={!root && !calendar && !query ? 'active' : ''}
            onClick={(e) => {
              e.preventDefault()
              zoom(null)
            }}
          >
            {access.root_node_id ? '分享内容' : '全部笔记'}
          </button>
        </summary>
        {[...rows.normal.slice(0, limit), ...rows.journal.slice(0, calendarLimit)].map(
          ({ id, depth }) => {
            const n = nodes.get(id)!
            const branch = childrenByParent.has(id)
            return (
              <div
                data-period={n.calendar_key}
                className={'library-row ' + (root === id ? 'active' : '')}
                key={id}
                style={{ paddingLeft: Math.min(depth * 17, 119) }}
              >
                <button
                  className="tree-toggle"
                  disabled={!branch}
                  aria-expanded={branch ? expanded.has(id) : undefined}
                  aria-label={(expanded.has(id) ? '收起' : '展开') + '目录 ' + n.content}
                  onClick={() => {
                    const next = new Set(expanded)
                    if (!next.delete(id)) next.add(id)
                    toggle(next)
                  }}
                >
                  {branch ? (
                    <ChevronRight className={expanded.has(id) ? 'rotate-90' : ''} />
                  ) : (
                    <span className="side-dot" />
                  )}
                </button>
                <button onClick={() => (id === calendarRoot ? goToday() : zoom(id))}>
                  {id === calendarRoot && <CalendarDays />}
                  <span className="truncate">{n.content || '未命名节点'}</span>
                </button>
              </div>
            )
          },
        )}
        {!access.root_node_id && !calendarRoot && (
          <div className="library-row" data-period="calendar">
            <button className="tree-toggle" aria-label="展开目录 Calendar" onClick={goToday}>
              <ChevronRight />
            </button>
            <button onClick={goToday}>
              <CalendarDays />
              Calendar
            </button>
          </div>
        )}
        {rows.journal.length > calendarLimit && (
          <button onClick={() => showMoreDays((n) => n + 40)}>更多日期</button>
        )}
        {rows.normal.length > limit && <button onClick={() => more((n) => n + 40)}>显示更多</button>}
      </details>
      {bookmarks.length > 0 && (
        <details open>
          <summary>
            <ChevronRight />
            收藏<small>{bookmarks.length}</small>
          </summary>
          {bookmarks.map((b) => entry(b, true))}
        </details>
      )}
      {recent.length > 0 && (
        <details>
          <summary>
            <ChevronRight />
            最近访问
          </summary>
          {recent.map((value) => entry({ kind: 'node', value }, false))}
        </details>
      )}
    </>
  )
}

export function UndoButtons() {
  const { canUndo, canRedo } = useStore()
  return (
    <>
      <button onClick={() => travel()} disabled={!canUndo}>
        <Undo2 />
        撤销操作
      </button>
      <button onClick={() => travel(true)} disabled={!canRedo}>
        <Redo2 />
        重做操作
      </button>
    </>
  )
}

function SelectionBar({ ids, clear }: { ids: string[]; clear: () => void }) {
  const [mode, set] = useState<'move' | 'mirror'>()
  const tree = useStore()
  const done = ids.every((id) => tree.nodes.get(id)?.is_completed)
  const blocked = new Set(ids)
  if (mode) {
    const queue = ids.slice()
    while (queue.length) {
      const parent = queue.pop()!
      for (const id of tree.childrenByParent.get(parent) ?? [])
        if (!blocked.has(id)) {
          blocked.add(id)
          queue.push(id)
        }
    }
  }
  return (
    <div className="bulkbar">
      <span>{ids.length} 项</span>
      <button
        title={done ? '取消完成' : '标记完成'}
        onClick={() =>
          void bulk(
            ids.map((id) => ({ kind: 'set', id, fields: { is_completed: !done } })),
            clear,
          )
        }
      >
        <Check />
        <span>{done ? '取消完成' : '完成'}</span>
      </button>
      <button title="批量移动" onClick={() => set('move')}>
        <Move />
        <span>移动</span>
      </button>
      <button
        title="批量复制"
        onClick={() =>
          void bulk(
            ids.map((id) => ({ kind: 'copy', id })),
            clear,
          )
        }
      >
        <Files />
        <span>副本</span>
      </button>
      <button title="批量镜像" onClick={() => set('mirror')}>
        <Copy />
        <span>镜像</span>
      </button>
      <button
        title="批量删除"
        onClick={() => {
          if (confirm('将所选节点和全部子项移入回收站？独立分享会失效。'))
            void bulk(
              ids.map((id) => ({ kind: 'delete', id })),
              clear,
            )
        }}
      >
        <Trash2 />
      </button>
      <button title="取消多选" onClick={clear}>
        <X />
      </button>
      {mode && (
        <Finder
          title={mode === 'move' ? '批量移动到' : '批量镜像到'}
          blocked={blocked}
          close={() => set(undefined)}
          pick={(parent_id) => {
            set(undefined)
            void bulk(
              ids.map((id) => ({ kind: mode, id, position: { parent_id } })),
              clear,
            )
          }}
        />
      )}
    </div>
  )
}
