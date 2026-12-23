import { Capture } from './Capture'
import { SearchFilters } from './SearchFilters'
import { toggleTerm, tokens } from './query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import {
  ArrowLeft,
  CalendarRange,
  Menu,
  SquarePen,
  ArrowDownToLine,
  ArrowUpFromLine,
  Ellipsis,
  Settings2,
  UserRound,
  Columns3,
  Radio,
  ChevronRight,
  CircleCheckBig,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  House,
  Inbox,
  Keyboard,
  Link2,
  UsersRound,
  ChevronDown,
  ListTree,
  PanelLeft,
  Plus,
  Search,
  Tags,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import {
  ancestors,
  dayKey,
  ensureDay,
  journalIndex,
  flatten,
  flush,
  entries,
  patch,
  startRealtime,
  type Layout,
  mutate,
  report,
  search,
  tagPattern,
  useStore,
  type Parent,
} from './store'
import type { Selection } from './Editor'
import { download, parseMarkdown, parseOpml } from './formats'
import Outline from './Outline'
import { Gate, type Access } from './Access'
import { Management, type Panel as Manager } from './Management'
import './style.css'
import './management.css'
import Board from './Board'
import { Navigation, Library, Quick, StarButton, NavArrows, UndoButtons } from './Navigation'
import {
  Calendar,
  CalendarPath,
  DayHeading,
  DayStrip,
  calendarIndex,
  validDay,
  type CalendarPage,
} from './Calendar'
import { Dates, TaskHost, TemplateButton } from './Tasks'
import { CalendarDays } from 'lucide-react'
import { CommandHost, Incoming } from './Commands'
import { DeleteNotice } from './Trash'
import './views.css'
import './commands.css'
import '@fontsource/courier-prime/latin-400.css'
import '@fontsource/courier-prime/latin-700.css'
import './workspace.css'

const keys = [
  ['节点命令（行首或空格后）', '/ 或 \\'],
  ['待办 / 标题 / 日期', '/todo · /heading · /date'],
  ['选区加粗 / 斜体 / 高亮', 'Ctrl / ⌘ + B / I / H'],
  ['快速记录', 'Ctrl / ⌘ + Shift + 空格'],
  ['快速跳转', 'Ctrl / ⌘ + K'],
  ['跳转到今天的笔记', 'Alt + T'],
  ['多选 / 连选', 'Ctrl / ⌘ 点击 · Shift 点击'],
  ['撤销 / 重做', 'Ctrl / ⌘ + Z / Shift + Z'],
  ['插入内部链接', '[['],
  ['在此插入镜像', '(('],
  ['拖动创建镜像', 'Shift + 拖动'],
  ['选择命令 / 返回', '↑ ↓ ↵ / Esc'],
  ['拆分节点', 'Enter'],
  ['行首合并至上一项', 'Backspace'],
  ['缩进 / 反缩进', 'Tab / Shift + Tab'],
  ['切换完成', 'Ctrl / ⌘ + Enter'],
  ['向上 / 向下移动', 'Alt + Shift + ↑ / ↓'],
  ['编辑备注', 'Shift + Enter'],
  ['聚焦搜索框', 'Esc'],
]
type Panel = 'keys' | 'files'
function Dialog({
  panel,
  root,
  close,
  imported,
}: {
  panel: Panel
  root: Parent
  close: () => void
  imported: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const pending = useStore((s) => s.pending)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  async function read(value: File) {
    setBusy(true)
    try {
      const text = await value.text()
      const rows = /\.(opml|xml)$/i.test(value.name) ? parseOpml(text) : parseMarkdown(text)
      await mutate('/import', { parent_id: root, rows })
      imported()
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
      close()
    }
  }
  return (
    <dialog ref={ref} onCancel={close} aria-label={panel === 'keys' ? '键盘快捷键' : '导入与导出'}>
      <div className="flex items-center justify-between">
        <h2>{panel === 'keys' ? '键盘快捷键' : '导入与导出'}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {panel === 'keys' ? (
        <>
          {keys.map(([label, key]) => (
            <div className="command" key={key}>
              {label}
              <kbd>{key}</kbd>
            </div>
          ))}
          <p>
            拖动节点左侧的手柄，放在另一行的上方、下方或中间。放在中间会成为子节点。手机上左滑打开命令，右滑切换完成。
          </p>
        </>
      ) : (
        <>
          <p>文件在本地解析，导入的节点会追加到{root ? '当前节点下' : '大纲末尾'}。</p>
          <input
            type="file"
            hidden
            accept=".opml,.xml,.md,.markdown"
            ref={file}
            onChange={(e) => {
              const value = e.target.files?.[0]
              if (value) void read(value)
            }}
          />
          <button className="upload" disabled={busy} onClick={() => file.current?.click()}>
            <FileUp />
            {busy ? '正在导入…' : '选择 OPML 或 Markdown 文件'}
          </button>
          <h3>导出{root ? '当前子树' : '全部笔记'}</h3>
          <p>包含备注、已完成和折叠的节点。</p>
          <div className="flex gap-2">
            <button
              className="secondary"
              disabled={busy || !!pending}
              onClick={() => download(useStore.getState(), root, 'opml')}
            >
              <ArrowDownToLine />
              OPML 2.0
            </button>
            <button
              className="secondary"
              disabled={busy || !!pending}
              onClick={() => download(useStore.getState(), root, 'md')}
            >
              <FileText />
              Markdown
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}

const narrow = () => window.matchMedia('(max-width: 760px)').matches
const completed = 'is:completed'
const empty = new Set<string>()
function App({ access }: { access: Access }) {
  const [manager, setManager] = useState<Manager | null>(null)
  const { editable, root_node_id: shared, user } = access
  const home = shared ? '分享内容' : '全部笔记'
  function manage(value: Manager) {
    flush()
    setManager(value)
    if (narrow()) setSidebar(false)
  }
  const tree = useStore()
  const { nodes, childrenByParent, ready, pending, dirty, error } = tree
  const [root, setRoot] = useState<Parent>(null)
  const [selected, select] = useState<Selection | null>(null)
  const [sidebar, setSidebar] = useState(!narrow())
  const [panel, setPanel] = useState<Panel | null>(null)
  const [hidden, setHidden] = useState(localStorage.getItem('hideCompleted') === '1')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ q: string; ids: Set<string> }>()
  const input = useRef<HTMLInputElement>(null)
  const capture = useRef<() => void>(null)
  const newColumn = useRef<() => void>(null)
  const [draft, onDraft] = useState(false)
  const [searchOpen, showSearch] = useState(false)
  const q = query.trim()
  const searching = q.length > 0
  const matches = searching ? (results?.q === q ? results.ids : empty) : undefined
  const activeTerms = tokens(q).map((t) => t.toLowerCase())
  const showCompleted = activeTerms.includes(completed)
  const inbox = !shared && !root && q === 'is:inbox'
  const hide = hidden && !showCompleted && !inbox
  const [popup, setPopup] = useState<'settings' | 'view'>()
  const [highlight, setHighlight] = useState<string>()
  function reveal(parent: Parent, key: string) {
    zoom(parent)
    const latest = useStore.getState()
    const id = latest.mirrors.get(key)?.target_node_id ?? key
    if (hidden && latest.nodes.get(id)?.is_completed) setHidden(false)
    setHighlight(key)
  }
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(undefined), 2500)
    return () => clearTimeout(timer)
  }, [highlight])
  useEffect(() => {
    if (!popup) return
    function outside(e: PointerEvent) {
      if (!(e.target as Element).closest('.popup-anchor')) setPopup(undefined)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [popup])
  const [expanded, setExpanded] = useState(new Set<string>())
  const topKey = 'flowcore.view.' + user?.id
  const [topView, setTopView] = useState<Layout>(() =>
    localStorage.getItem(topKey) === 'board' ? 'board' : 'list',
  )
  const [viewer, setViewer] = useState<Record<string, Layout>>({})
  const layoutNode = root ?? shared ?? null
  const layout = layoutNode ? (viewer[layoutNode] ?? nodes.get(layoutNode)?.layout ?? 'list') : topView
  const [page, showCalendar] = useState<CalendarPage>()
  const navigationId = useRef(0)
  const calendar = page?.mode === 'day' ? undefined : page
  const journals = useMemo(() => journalIndex(nodes), [nodes])
  const period = root && nodes.get(root)?.calendar_key
  const journal =
    !searching && !calendar && period?.length === 10 && journals.get(period)?.id === root
      ? period
      : undefined
  const isCalendar = !!calendar
  const day = calendar?.mode === 'agenda' ? calendar.day : undefined
  const month = calendar?.mode === 'month'
  const dates = useMemo(
    () => (isCalendar ? calendarIndex({ nodes, childrenByParent }, layoutNode, hide) : undefined),
    [nodes, childrenByParent, layoutNode, hide, isCalendar],
  )
  const board = !calendar && !searching && layout === 'board'
  function switchView(next: Layout) {
    if (calendar) zoom(root)
    flush()
    select(null)
    if (!layoutNode) {
      setTopView(next)
      localStorage.setItem(topKey, next)
    } else if (editable) patch(layoutNode, { layout: next })
    else setViewer({ ...viewer, [layoutNode]: next })
  }
  const childrenOf = useMemo(
    () => entries({ nodes, childrenByParent }, tree.mirrors),
    [nodes, childrenByParent, tree.mirrors],
  )
  const dailyChildren = useMemo(() => {
    if (!day || !dates) return childrenOf
    return (id: Parent) => {
      if (!id) return dates.roots.get(day)?.map((row) => ({ ...row })) ?? []
      return childrenOf(id).filter((row) => {
        const date = nodes.get(row.id)?.meta.date
        return !date || date === day
      })
    }
  }, [dates, day, nodes, childrenOf])
  const lines = useMemo(
    () =>
      board || month
        ? []
        : flatten(
            { nodes, childrenByParent },
            day ? null : root,
            hide,
            matches,
            dailyChildren,
            expanded,
          ),
    [board, month, nodes, childrenByParent, root, day, hide, matches, dailyChildren, expanded],
  )
  const path = ancestors(tree, root)
  const current = root ? nodes.get(root) : null
  const label = current?.content || (root ? '未命名节点' : home)
  const { tags, done, waiting } = useMemo(() => {
    const tags = new Map<string, number>()
    let waiting = 0
    let done = 0
    for (const node of nodes.values()) {
      if (node.inbox) waiting++
      if (node.is_completed) done++
      const unique = new Set((node.content + ' ' + node.note).match(tagPattern))
      unique.forEach((tag) => {
        if (tag.startsWith('#')) tags.set(tag, (tags.get(tag) ?? 0) + 1)
      })
    }
    return { tags, done, waiting }
  }, [nodes])

  function focusSearch() {
    if (narrow())
      flushSync(() => {
        setSidebar(false)
        showSearch(true)
      })
    input.current?.focus()
    input.current?.select()
  }
  function filter(value: string) {
    navigationId.current++
    if (location.hash.startsWith('#calendar/')) {
      history.pushState(null, '', location.pathname + (root ? '#node/' + root : ''))
    }
    showCalendar(undefined)
    flush()
    select(null)
    if (!value) showSearch(false)
    setQuery(value)
    if (narrow()) setSidebar(false)
  }
  function filterTag(value: string) {
    filter(value ? toggleTerm(q, value) : '')
  }
  function zoom(id: Parent, page?: CalendarPage) {
    const request = ++navigationId.current
    if (page?.mode === 'day' && !shared) {
      const key = page.today ? dayKey() : page.day
      if (!validDay(key)) return
      ensureDay(key, (target) => {
        if (request === navigationId.current) navigate(target, { ...page, day: key })
      })
      return
    }
    navigate(id, page?.mode === 'day' ? { ...page, mode: 'agenda' } : page)
  }
  function navigate(id: Parent, page?: CalendarPage) {
    flush()
    select(null)
    setQuery('')
    setPopup(undefined)
    showSearch(false)
    if (narrow()) setSidebar(false)
    showCalendar(page)
    const hash = page?.today
      ? '#calendar/today'
      : page
        ? '#calendar/' + page.mode + '/' + page.day + (id && page.mode !== 'day' ? '/' + id : '')
        : id
          ? '#node/' + id
          : ''
    if (location.hash !== hash) history.pushState(null, '', location.pathname + hash)
    setHighlight(undefined)
    setRoot(id)
  }
  function today() {
    zoom(null, { mode: shared ? 'agenda' : 'day', day: dayKey(), today: true })
  }
  function open(value: Panel) {
    flush()
    setPanel(value)
    if (narrow()) setSidebar(false)
  }
  function add() {
    const parent_id = layoutNode
    const date = calendar?.day
    if (date) {
      void mutate('/import', { parent_id, rows: [{ depth: 0, meta: { date } }] }, (id) => {
        if (month) zoom(root, { mode: 'agenda', day: date })
        if (id) select({ id })
      })
      return
    }
    if (board) {
      newColumn.current?.()
      return
    }
    void mutate('', { parent_id }, (id) => {
      if (!journal) filter('')
      if (id) select({ id })
    })
  }

  useEffect(() => {
    if (!ready) return
    function follow() {
      if (location.hash === '#calendar/today') {
        today()
        return
      }
      const cal = location.hash.match(
        /^#calendar\/(day|agenda|month)\/(\d{4}-\d{2}-\d{2})(?:\/([0-9a-f-]+))?$/,
      )
      if (cal && validDay(cal[2])) {
        if (cal[3] && !useStore.getState().nodes.has(cal[3])) report('该节点已删除或不在当前访问范围内')
        else
          zoom(cal[3] ?? null, {
            mode: cal[1] === 'month' ? 'month' : cal[1] === 'day' && !cal[3] ? 'day' : 'agenda',
            day: cal[2],
          })
        return
      }
      const id = location.hash.match(/^#node\/([0-9a-f-]+)$/i)?.[1]
      if (!id) {
        if (!location.hash) zoom(null)
        return
      }
      if (useStore.getState().nodes.has(id)) zoom(id)
      else report('该节点已删除或不在当前访问范围内')
    }
    follow()
    window.addEventListener('hashchange', follow)
    return () => window.removeEventListener('hashchange', follow)
  }, [ready])
  useEffect(() => {
    if (!page?.today) return
    const currentDay = page.day
    function checkDay() {
      if (currentDay !== dayKey() && location.hash === '#calendar/today') today()
    }
    const interval = window.setInterval(checkDay, 60000)
    document.addEventListener('visibilitychange', checkDay)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', checkDay)
    }
  }, [page?.today, page?.day])
  useEffect(() => {
    const stop = startRealtime()
    const media = window.matchMedia('(max-width: 760px)')
    const resize = () => setSidebar(!media.matches)
    media.addEventListener('change', resize)
    function key(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]')
      )
        return
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.code === 'KeyT' || event.key.toLowerCase() === 't')
      ) {
        event.preventDefault()
        if (!event.repeat && useStore.getState().ready) today()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (document.querySelector('.popup')) {
          setPopup(undefined)
          return
        }
        if (document.activeElement === input.current) setQuery('')
        focusSearch()
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      stop()
      media.removeEventListener('change', resize)
      window.removeEventListener('keydown', key)
    }
  }, [])

  useEffect(() => {
    if (root && ready && !nodes.has(root)) setRoot(null)
    if (selected && !nodes.has(selected.id)) select(null)
  }, [nodes, root, ready, selected])

  useEffect(() => {
    if (!q) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const ids = await search(q, controller.signal)
        if (!controller.signal.aborted) setResults({ q, ids })
      } catch (e) {
        if (!controller.signal.aborted) report(e)
      }
    }, 100)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [q, nodes, dirty, pending])

  return (
    <Navigation
      access={access}
      root={root}
      query={q}
      calendar={page}
      lines={lines}
      hide={hide}
      zoom={zoom}
      search={(v, scope = null) => {
        zoom(scope)
        filter(v)
      }}
    >
      <TaskHost>
        <CommandHost access={access} childrenOf={childrenOf} manage={manage} zoom={zoom} reveal={reveal}>
          <div className={'app flex ' + (sidebar ? 'sidebar-open' : '')}>
            {sidebar && (
              <>
                <button className="shade" aria-label="收起导航" onClick={() => setSidebar(false)} />
                <aside>
                  <div className="brand">
                    <span>
                      <Workflow size={21} strokeWidth={2.2} />
                    </span>
                    FlowCore
                  </div>
                  <button
                    className="close-drawer"
                    aria-label="关闭侧栏"
                    onClick={() => setSidebar(false)}
                  >
                    <ArrowLeft />
                  </button>
                  <nav>
                    <Quick />
                    {!shared && (
                      <button
                        className={inbox ? 'active' : ''}
                        onClick={() => {
                          zoom(null)
                          filter('is:inbox')
                        }}
                      >
                        <Inbox />
                        收件箱<small>{waiting || ''}</small>
                      </button>
                    )}
                    {!shared && ready && (
                      <button
                        onClick={() => {
                          if (narrow()) setSidebar(false)
                          capture.current?.()
                        }}
                      >
                        <SquarePen />
                        草稿{draft && <small className="draft-count">1</small>}
                      </button>
                    )}
                    <button
                      className={(journal ?? day) === dayKey() ? 'active' : ''}
                      title="今天 · Alt+T"
                      aria-keyshortcuts="Alt+T"
                      onClick={today}
                    >
                      <CalendarRange />
                      今天
                    </button>
                  </nav>
                  <div className="side-content min-h-0 flex-1 overflow-auto">
                    <Library />
                    <Dates />
                    <button
                      className={q === completed ? 'active' : ''}
                      onClick={() => {
                        zoom(null)
                        filter(completed)
                      }}
                    >
                      <CircleCheckBig />
                      已完成<small>{done}</small>
                    </button>
                    <details open={tags.size > 0}>
                      <summary>
                        <ChevronRight />
                        <Tags />
                        标签<small>{tags.size || ''}</small>
                      </summary>
                      <div className="tags">
                        {' '}
                        {!tags.size && (
                          <p>
                            输入 <b>#标签</b> 归类笔记
                          </p>
                        )}
                        {Array.from(tags, ([tag, count]) => (
                          <button
                            key={tag}
                            className={activeTerms.includes(tag.toLowerCase()) ? 'active' : ''}
                            onClick={() => {
                              filterTag(tag)
                            }}
                          >
                            <b>#</b>
                            <span className="truncate">{tag.slice(1)}</span>
                            <small>{count}</small>
                          </button>
                        ))}
                      </div>
                    </details>
                  </div>
                  {editable && ready && (
                    <button
                      className="drawer-add"
                      onClick={() => {
                        if (narrow()) setSidebar(false)
                        add()
                      }}
                    >
                      <Plus />
                      {board ? '新建看板列' : '新建条目'}
                    </button>
                  )}
                  <footer>
                    {!shared && (
                      <button onClick={() => manage({ kind: 'shares' })}>
                        <Link2 />
                        我的分享
                      </button>
                    )}
                    {!shared && (
                      <button onClick={() => manage({ kind: 'trash' })}>
                        <Trash2 />
                        回收站
                      </button>
                    )}
                    <div className="popup-anchor">
                      <button
                        className="profile"
                        aria-label="设置与工具"
                        title="设置与工具"
                        aria-expanded={popup === 'settings'}
                        onClick={() => setPopup(popup === 'settings' ? undefined : 'settings')}
                      >
                        {user ? (
                          <span className="avatar">{user.display_name.slice(0, 1)}</span>
                        ) : (
                          <Settings2 />
                        )}
                        <span className="truncate flex-1">{user?.display_name || '设置与工具'}</span>
                        <ChevronDown />
                      </button>
                      {popup === 'settings' && (
                        <div className="popup" onClick={() => setPopup(undefined)}>
                          {user ? (
                            <button aria-label="我的账号" onClick={() => manage({ kind: 'account' })}>
                              <UserRound />
                              我的账号
                            </button>
                          ) : (
                            <a className="home-link" href="/">
                              返回我的笔记
                            </a>
                          )}

                          {user?.role === 'admin' && (
                            <button onClick={() => manage({ kind: 'users' })}>
                              <UsersRound />
                              用户管理
                            </button>
                          )}
                          {!shared && (
                            <button onClick={() => open('files')}>
                              <ArrowUpFromLine />
                              导入与导出
                            </button>
                          )}
                          <button onClick={() => open('keys')}>
                            <Keyboard />
                            键盘快捷键
                          </button>
                        </div>
                      )}
                    </div>{' '}
                  </footer>
                </aside>
              </>
            )}
            <main className={'min-w-0 flex-1 flex flex-col' + (journal ? ' journal' : '')}>
              <header className={searchOpen || query ? 'search-visible' : ''}>
                <div className="dock">
                  <button
                    className="icon"
                    title="切换侧栏"
                    aria-label="切换侧栏"
                    onClick={() => setSidebar(!sidebar)}
                  >
                    <PanelLeft className="desktop-only" />
                    <Menu className="mobile-only" />
                  </button>
                  <NavArrows />
                  <button
                    className="mobile-only"
                    aria-label={board ? '新建看板列' : '新增条目'}
                    disabled={!editable || !ready}
                    onClick={add}
                  >
                    <Plus />
                  </button>
                  <button className="mobile-only" aria-label="今日日历" onClick={today}>
                    <CalendarRange />
                  </button>
                  <button className="mobile-only" aria-label="打开搜索" onClick={focusSearch}>
                    <Search />
                  </button>
                </div>
                <div className="crumbs flex items-center min-w-0 flex-1">
                  <button onClick={() => zoom(null)} aria-label="返回全部笔记">
                    <House />
                    {!calendar && !journal && <span>{home}</span>}
                  </button>
                  {path.map((p) => (
                    <div className="crumb" key={p.id}>
                      <ChevronRight />
                      <button onClick={() => zoom(p.id)}>
                        {p.calendar_key === 'calendar' && <CalendarDays />}
                        {p.content || '未命名节点'}
                      </button>
                    </div>
                  ))}
                  {calendar && <CalendarPath page={calendar} />}
                </div>
                <span
                  className={'signal ' + (tree.online ? 'live' : '')}
                  title={tree.online ? '实时协同已连接' : '正在重新连接'}
                >
                  <Radio />
                </span>
                <div
                  className={
                    'status ' + (error ? 'failure' : editable && !dirty && !pending ? 'quiet' : '')
                  }
                  role="status"
                >
                  {!editable ? (
                    '只读分享'
                  ) : error ? (
                    '请检查错误'
                  ) : dirty || pending ? (
                    '保存中…'
                  ) : ready ? (
                    <>{shared ? '已保存更改' : '已保存到本地'}</>
                  ) : null}
                </div>
                {!shared && ready && <Capture ref={capture} onDraft={onDraft} />}
                <div className="search" role="search">
                  <Search />
                  <input
                    ref={input}
                    value={query}
                    onChange={(e) => {
                      const value = e.target.value
                      filter(value)
                      showSearch(true)
                    }}
                    placeholder="搜索笔记"
                    aria-label="搜索笔记"
                  />
                  {query || searchOpen ? (
                    <button
                      aria-label="清除搜索"
                      onClick={() => (query ? filter('') : showSearch(false))}
                    >
                      <X />
                    </button>
                  ) : (
                    <kbd>Esc</kbd>
                  )}
                  <SearchFilters q={q} change={filter} />
                </div>
                <button
                  className="icon desktop-only today-shortcut"
                  aria-label="跳转到今天"
                  title="今天 · Alt+T"
                  onClick={today}
                >
                  <CalendarRange />
                </button>
              </header>
              <section className={board || month ? 'paper wide' : 'paper'}>
                <div className="heading">
                  <h1>
                    {journal ? (
                      <DayHeading day={journal} title={current?.content} />
                    ) : day ? (
                      <DayHeading day={day} />
                    ) : month ? (
                      root ? (
                        label + ' · 日历'
                      ) : (
                        'Calendar'
                      )
                    ) : searching ? (
                      ({
                        [completed]: '已完成',
                        'is:inbox': '收件箱',
                        'date:today': '今天',
                        'date:tomorrow': '明天',
                        'date:overdue': '逾期',
                      }[q] ?? '搜索结果')
                    ) : (
                      label
                    )}
                  </h1>
                  {!calendar && <StarButton />}
                  {root && !calendar && !searching && <Incoming id={root} />}
                  {shared && <span className="badge scope">{editable ? '可编辑' : '只读'}</span>}
                  {user?.is_trial && (
                    <button
                      className="badge"
                      title="所有试用访客共享这些笔记，点击查看账号或退出"
                      onClick={() => manage({ kind: 'account' })}
                    >
                      共享试用
                    </button>
                  )}
                  {searching && <span className="count">{lines.length}</span>}
                  <div className="flex-1" />
                  {editable && ready && !searching && !calendar && !board && lines.length > 0 && (
                    <button
                      className="icon new-node"
                      aria-label="新建节点"
                      title="新建节点"
                      onClick={add}
                    >
                      <Plus />
                    </button>
                  )}
                  {ready && !inbox && (!showCompleted || !searching) && (
                    <div className="popup-anchor view-menu">
                      <button
                        className={'icon ' + (hide ? 'filtered' : '')}
                        aria-label="视图选项"
                        title="视图选项"
                        aria-expanded={popup === 'view'}
                        onClick={() => setPopup(popup === 'view' ? undefined : 'view')}
                      >
                        <Ellipsis />
                      </button>
                      {popup === 'view' && (
                        <div className="popup" onClick={() => setPopup(undefined)}>
                          {editable && <UndoButtons />}
                          {!searching && (
                            <>
                              <button
                                aria-label="大纲视图"
                                aria-pressed={!board && !calendar}
                                onClick={() => switchView('list')}
                              >
                                <ListTree />
                                大纲视图
                              </button>
                              <button
                                aria-label="看板视图"
                                aria-pressed={board}
                                onClick={() => switchView('board')}
                              >
                                <Columns3 />
                                看板视图
                              </button>
                              <button
                                aria-label="日历视图"
                                aria-pressed={month}
                                onClick={() =>
                                  zoom(journal ? null : root, {
                                    mode: 'month',
                                    day: journal ?? calendar?.day ?? dayKey(),
                                  })
                                }
                              >
                                <CalendarDays />
                                日历视图
                              </button>
                              <button
                                aria-label="按日期查看任务"
                                aria-pressed={!!day}
                                onClick={() =>
                                  zoom(journal ? null : root, {
                                    mode: 'agenda',
                                    day: journal ?? calendar?.day ?? dayKey(),
                                  })
                                }
                              >
                                <CalendarRange />
                                按日期查看任务
                              </button>
                              {editable && !calendar && <TemplateButton />}
                            </>
                          )}
                          {!showCompleted && (
                            <button
                              className="visibility"
                              aria-pressed={hide}
                              title={hide ? '显示已完成' : '隐藏已完成'}
                              onClick={() => {
                                setHidden(!hidden)
                                localStorage.setItem('hideCompleted', hidden ? '0' : '1')
                              }}
                            >
                              {hide ? <EyeOff /> : <Eye />}
                              <span>{hide ? '显示已完成' : '隐藏已完成'}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {journal && <DayStrip day={journal} journals={journals} />}
                {day && dates && <DayStrip day={day} groups={dates.groups} />}
                {!calendar && !searching && current?.note && <p className="subtitle">{current.note}</p>}
              </section>
              {!ready ? (
                <p className="empty">{error ? '无法加载大纲' : '正在加载…'}</p>
              ) : month && dates ? (
                <Calendar day={calendar.day} groups={dates.groups} />
              ) : board ? (
                <Board
                  newColumn={newColumn}
                  key={layoutNode}
                  highlightKey={highlight}
                  root={layoutNode}
                  nodes={nodes}
                  childrenOf={childrenOf}
                  hide={hide}
                  editable={editable}
                  zoom={zoom}
                  filter={filterTag}
                  search={focusSearch}
                  files={(node) => manage({ kind: 'attachments', node })}
                />
              ) : (
                <Outline
                  journal={!!journal}
                  day={day}
                  dailyChildren={dailyChildren}
                  childrenOf={childrenOf}
                  expanded={expanded}
                  highlight={highlight}
                  toggleRef={(key) =>
                    setExpanded((prev) => {
                      const next = new Set(prev)
                      if (!next.delete(key)) next.add(key)
                      return next
                    })
                  }
                  access={access}
                  manage={manage}
                  tree={tree}
                  lines={lines}
                  root={root}
                  inbox={inbox}
                  searching={searching}
                  zoom={zoom}
                  filter={filterTag}
                  focusSearch={focusSearch}
                  files={() => open('files')}
                  selected={selected}
                  select={select}
                  add={add}
                />
              )}
            </main>
            {panel && (
              <Dialog
                panel={panel}
                root={root}
                close={() => setPanel(null)}
                imported={() => filter('')}
              />
            )}

            {manager && <Management panel={manager} access={access} close={() => setManager(null)} />}
            {!shared && !error && <DeleteNotice />}
            {error && (
              <div role="alert">
                {error}
                <button aria-label="关闭提示" onClick={() => useStore.setState({ error: '' })}>
                  <X />
                </button>
              </div>
            )}
          </div>
        </CommandHost>
      </TaskHost>
    </Navigation>
  )
}

createRoot(document.getElementById('root')!).render(<Gate>{(a) => <App access={a} />}</Gate>)
